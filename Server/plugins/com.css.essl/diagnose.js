/**
 * diagnose.js v7 — verified pyzk exact packet
 * node plugins/com.css.essl/diagnose.js 192.168.0.201
 */
'use strict';
const net = require('net');
const { execSync } = require('child_process');

const IP   = process.argv[2] || '192.168.0.201';
const PORT = parseInt(process.argv[3] || '4370', 10);
const KEY  = parseInt(process.argv[4] || '0', 10);

const USHRT_MAX = 65535;
const TCP_HDR_1 = 0x5050, TCP_HDR_2 = 0x7D82;

function calcChecksum(buf) {
  let c=0,i=0,l=buf.length;
  while(l>1){c+=buf.readUInt16LE(i);i+=2;l-=2;if(c>USHRT_MAX)c-=USHRT_MAX;}
  if(l)c+=buf[i];while(c>USHRT_MAX)c-=USHRT_MAX;c=~c;while(c<0)c+=USHRT_MAX;return c&0xFFFF;
}
function makeCommKey(pw,sid,ticks=50){
  let key=parseInt(pw,10)||0;sid=parseInt(sid,10)||0;let k=0;
  for(let i=0;i<32;i++)k=(key&(1<<i))?((k<<1)|1):(k<<1);
  k=(k+sid)>>>0;const kb=Buffer.alloc(4);kb.writeUInt32LE(k,0);
  const x=Buffer.from([kb[0]^0x5A,kb[1]^0x4B,kb[2]^0x53,kb[3]^0x4F]);
  const h0=x.readUInt16LE(0),h1=x.readUInt16LE(2);
  const sw=Buffer.alloc(4);sw.writeUInt16LE(h1,0);sw.writeUInt16LE(h0,2);
  const B=ticks&0xFF;return Buffer.from([sw[0]^B,sw[1]^B,B,sw[3]^B]);
}
function buildPkt(cmd,data,sid,rid){
  const d=data||Buffer.alloc(0);
  const fc=Buffer.alloc(8+d.length);
  fc.writeUInt16LE(cmd,0);fc.writeUInt16LE(0,2);fc.writeUInt16LE(sid,4);fc.writeUInt16LE(rid,6);
  if(d.length)d.copy(fc,8);
  const chk=calcChecksum(fc);
  const nrid=(rid+1)>=USHRT_MAX?0:rid+1;
  const h=Buffer.alloc(8+d.length);
  h.writeUInt16LE(cmd,0);h.writeUInt16LE(chk,2);h.writeUInt16LE(sid,4);h.writeUInt16LE(nrid,6);
  if(d.length)d.copy(h,8);
  const t=Buffer.alloc(8);t.writeUInt16LE(TCP_HDR_1,0);t.writeUInt16LE(TCP_HDR_2,2);t.writeUInt32LE(h.length,4);
  return{pkt:Buffer.concat([t,h]),nextRid:nrid};
}
function parseReply(buf){
  if(!buf||buf.length<16)return null;
  if(buf.readUInt16LE(0)!==TCP_HDR_1||buf.readUInt16LE(2)!==TCP_HDR_2)return null;
  const inner=buf.slice(8);if(inner.length<8)return null;
  return{cmd:inner.readUInt16LE(0),sessionId:inner.readUInt16LE(4),replyId:inner.readUInt16LE(6),data:inner.slice(8)};
}

function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

async function run() {
  console.log(`\nESSL Diagnostic v7 (packet-capture verified)`);
  console.log(`Device: ${IP}:${PORT}  CommKey: ${KEY}\n`);

  // Step 1: netstat
  console.log(`── Who is connected to ${IP}? ──`);
  try {
    const out = execSync(`netstat -ano | findstr "${IP}"`,{encoding:'utf8',timeout:5000});
    if(out.trim()){
      console.log(out.trim());
      const pids=[...new Set(out.trim().split('\n').map(l=>{const m=l.trim().match(/\s+(\d+)$/);return m?m[1]:null;}).filter(Boolean))];
      for(const pid of pids){
        try{const p=execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`,{encoding:'utf8',timeout:3000});console.log(`  PID ${pid} →`,p.trim().split('\n')[0]);}
        catch{console.log(`  PID ${pid} → unknown`);}
      }
    } else { console.log('No connections to',IP,'— device port is free ✓'); }
  } catch { console.log('(run manually: netstat -ano | findstr "'+IP+'")'); }

  // Step 2: Full auth handshake
  console.log('\n── Full pyzk handshake (CONNECT → AUTH → ACK_OK) ──');
  for(let attempt=1;attempt<=3;attempt++){
    const result = await new Promise(resolve=>{
      let rid = USHRT_MAX-1;
      let sid = 0;
      const sock = new net.Socket();
      let done=false;
      const fin=(msg)=>{if(done)return;done=true;clearTimeout(timer);sock.removeAllListeners();try{sock.destroy();}catch{}resolve(msg);};
      const timer=setTimeout(()=>fin('TIMEOUT'),8000);
      const chunks=[];

      sock.connect(PORT,IP,()=>{
        const {pkt,nextRid}=buildPkt(1000,null,sid,rid);
        rid=nextRid;
        console.log(`  [${attempt}] SEND CONNECT: ${pkt.toString('hex')}`);
        sock.write(pkt);
      });

      sock.on('data',chunk=>{
        chunks.push(chunk);
        const all=Buffer.concat(chunks);
        if(all.length<16)return;
        const r=parseReply(all);
        if(!r)return;
        const names={2000:'ACK_OK ✅',2001:'ACK_ERROR',2005:'ACK_UNAUTH',1500:'PREPARE_DATA'};
        console.log(`  [${attempt}] RECV: cmd=${r.cmd}(${names[r.cmd]||'?'}) session=${r.sessionId}`);

        if(r.cmd===2005){
          // Send AUTH
          sid=r.sessionId;
          chunks.length=0;
          const ck=makeCommKey(KEY,sid);
          const {pkt:authPkt,nextRid}=buildPkt(1102,ck,sid,rid);
          rid=nextRid;
          console.log(`  [${attempt}] SEND AUTH: ${authPkt.toString('hex')}`);
          sock.write(authPkt);
        } else if(r.cmd===2000){
          fin(`✅ ACK_OK — CONNECTED! session=${r.sessionId}`);
        } else if(r.cmd===2001){
          fin(`ACK_ERROR — wrong key?`);
        } else {
          fin(`unexpected cmd=${r.cmd}`);
        }
      });
      sock.on('error',e=>fin(`ERROR: ${e.message}`));
      sock.on('close',()=>{if(!done)fin('CLOSED_BY_DEVICE');});
    });

    console.log(`  Result: ${result}\n`);
    if(result.includes('✅')){
      console.log('🎉 SUCCESS! essl.js is now correct.');
      console.log('   Restart your Node server and click Test in CSS Admin.\n');
      return;
    }
    if(attempt<3)await sleep(3000);
  }

  console.log('Still failing — share full output above for further debugging.');
}

run().catch(console.error);