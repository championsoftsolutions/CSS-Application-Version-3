import socket
import sys

# Monkey-patch socket to capture exact bytes
original_send = socket.socket.send
original_sendto = socket.socket.sendto

def patched_send(self, data, *args):
    print(f"SEND TCP ({len(data)}B): {data.hex()}")
    return original_send(self, data, *args)

def patched_sendto(self, data, *args):
    print(f"SEND UDP ({len(data)}B): {data.hex()}")
    return original_sendto(self, data, *args)

socket.socket.send   = patched_send
socket.socket.sendto = patched_sendto

# Also patch recv
original_recv = socket.socket.recv
def patched_recv(self, size, *args):
    data = original_recv(self, size, *args)
    if data:
        print(f"RECV ({len(data)}B): {data.hex()}")
    return data
socket.socket.recv = patched_recv

from zk import ZK
print("Connecting to 192.168.0.201:4370 ...")
try:
    zk = ZK('192.168.0.201', port=4370, timeout=10, password=0, force_udp=False, ommit_ping=True)
    conn = zk.connect()
    print("CONNECTED!")
    conn.disconnect()
except Exception as e:
    print(f"Error: {e}")