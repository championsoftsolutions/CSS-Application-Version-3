#!/usr/bin/env node
/**
 * V4 build — release step (runs first in PGBuild_EXE_Final.bat).
 *
 *  1. Version: 4.0.N → 4.0.N+1 in css-app, css-dev, css-admin and Server (package.json + lock),
 *     so every build has its own version (the UIs show it from package.json).
 *  2. Release notes for DEVELOPERS (css-dev / css-app changes only), grouped
 *     Form · Report · Dashboard · CView · Other:
 *       - release-notes/unreleased.json — notes written with each fix / feature (preferred)
 *       - plus every git commit since the last build that touched css-app/ or css-dev/ and is
 *         not already covered by a note (classified from its changed paths and subject)
 *     Writes release-notes/v<version>.md, release-notes/README.md (all builds, newest first),
 *     release-notes/releases.json and css-dev/src/releaseNotes.json (the css-dev Release Notes page),
 *     then empties unreleased.json and records the build in release-notes/build-state.json.
 *
 * Usage:  node tools/release.js            bump + notes
 *         node tools/release.js --dry-run  show what the next build would write, change nothing
 *         node tools/release.js --no-bump  notes only, keep the version (re-run after a failed build)
 *
 * unreleased.json shape:
 *   { "items": [ { "area": "Form|Report|Dashboard|CView|Other", "app": "css-dev|css-app|both",
 *                  "type": "New|Fix|Change", "title": "…", "detail": "…", "commits": ["abc1234"] } ] }
 */
'use strict'
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const NOTES = path.join(ROOT, 'release-notes')
const AREAS = ['Form', 'Report', 'Dashboard', 'CView', 'Other']
const APPS = ['css-dev', 'css-app']
const PKG_DIRS = ['css-app', 'css-dev', 'css-admin', 'Server']
const args = new Set(process.argv.slice(2))
const DRY = args.has('--dry-run')
const NO_BUMP = args.has('--no-bump')

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return fb } }
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n', 'utf8')
const git = cmd => execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

// ── 1. version ────────────────────────────────────────────────────────────────
const current = readJson(path.join(ROOT, 'css-app', 'package.json'), {}).version || '4.0.0'
const [maj, min, pat] = current.split('.').map(n => parseInt(n, 10) || 0)
const version = NO_BUMP ? current : `${maj}.${min}.${pat + 1}`

function bumpFile(file, from, to, onlyTopLines) {
  if (!fs.existsSync(file)) return false
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  let changed = false
  for (let i = 0; i < lines.length && (!onlyTopLines || i < onlyTopLines); i++) {
    const m = lines[i].match(/^(\s*"version":\s*")([^"]+)(".*)$/)
    if (m && m[2] === from) { lines[i] = m[1] + to + m[3]; changed = true; if (!onlyTopLines) break }
  }
  if (changed && !DRY) fs.writeFileSync(file, lines.join('\n'), 'utf8')
  return changed
}

// ── 2. notes ──────────────────────────────────────────────────────────────────
const unreleased = readJson(path.join(NOTES, 'unreleased.json'), { items: [] })
const state = readJson(path.join(NOTES, 'build-state.json'), {})
const head = git('rev-parse --short HEAD')

const norm = it => ({
  area: AREAS.includes(it.area) ? it.area : 'Other',
  app: it.app === 'both' || APPS.includes(it.app) ? it.app : 'css-app',
  type: ['New', 'Fix', 'Change'].includes(it.type) ? it.type : 'Change',
  title: String(it.title || '').trim(),
  detail: String(it.detail || '').trim(),
  commits: Array.isArray(it.commits) ? it.commits.map(c => String(c).slice(0, 7)) : [],
})
const items = (unreleased.items || []).map(norm).filter(it => it.title)
const covered = new Set(items.flatMap(it => it.commits))

/** area of a commit from its changed files (most files wins) and subject words */
function areaOf(files, subject) {
  const s = subject.toLowerCase()
  if (/^(report|reports)\b/.test(s)) return 'Report'
  if (/^(dashboard)\b/.test(s)) return 'Dashboard'
  if (/^(cview|c-view)\b/.test(s)) return 'CView'
  if (/^(form|forms|grid|pop.?grid|row entry)\b/.test(s)) return 'Form'
  const score = { Form: 0, Report: 0, Dashboard: 0, CView: 0 }
  for (const f of files) {
    const p = f.toLowerCase()
    if (/\/cview\//.test(p)) score.CView++
    else if (/dashboard/.test(p)) score.Dashboard++
    else if (/\/reports?\/|reportviewer|report/.test(p)) score.Report++
    else if (/\/forms?\/|formservice|gridocument|griddocument|fieldcomponents|formpreview|\/designer\//.test(p)) score.Form++
  }
  const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0]
  return best[1] > 0 ? best[0] : 'Other'
}

let commitCount = 0
if (state.lastBuildCommit) {
  let log = ''
  try {
    log = git(`log --no-merges --date=short --name-only --format=%x1e%h%x1f%ad%x1f%an%x1f%s%x1f%b%x1f ${state.lastBuildCommit}..HEAD -- css-app css-dev`)
  } catch (e) { console.warn(`[release] git log failed (${e.message.split('\n')[0]}) — notes file only`) }
  for (const rec of log.split('\x1e').map(r => r.trim()).filter(Boolean)) {
    const [hash, , , subject, body = '', fileBlock = ''] = rec.split('\x1f')
    if (!subject || covered.has(hash)) continue
    // files the build itself writes (version bump, the notes JSON) say nothing about a change —
    // a commit of only those (the "Build v4.0.N" commit) is not a release note
    const files = fileBlock.split('\n').map(f => f.trim()).filter(Boolean)
      .filter(f => !/(^|\/)package(-lock)?\.json$/.test(f) && f !== 'css-dev/src/releaseNotes.json')
    if (!files.length) continue
    const inDev = files.some(f => f.startsWith('css-dev/')), inApp = files.some(f => f.startsWith('css-app/'))
    const detail = body.split('\n').map(l => l.trim())
      .filter(l => l && !/^co-authored-by:/i.test(l) && !/generated with/i.test(l)).join(' ')
    items.push({
      area: areaOf(files, subject),
      app: inDev && inApp ? 'both' : inDev ? 'css-dev' : 'css-app',
      type: /\bfix(es|ed)?\b|^fix/i.test(subject) ? 'Fix' : 'Change',
      title: subject.replace(/^(fix|feat|chore)(\([^)]*\))?:\s*/i, ''),
      detail: detail.length > 600 ? detail.slice(0, 597) + '…' : detail,
      commits: [hash],
    })
    commitCount++
  }
}

// ── 3. write ──────────────────────────────────────────────────────────────────
const release = { version, date: today(), commit: head, items }
const appLabel = a => (a === 'both' ? 'css-dev + css-app' : a)
function releaseMd(r) {
  const out = [`## v${r.version} — ${r.date}`, '']
  if (!r.items.length) { out.push('_No css-dev / css-app changes in this build._', ''); return out.join('\n') }
  for (const area of AREAS) {
    const list = r.items.filter(i => i.area === area)
    if (!list.length) continue
    out.push(`### ${area}`, '')
    const order = it => (it.app === 'css-dev' ? 0 : it.app === 'both' ? 1 : 2) * 10 + ['New', 'Change', 'Fix'].indexOf(it.type)
    for (const it of [...list].sort((a, b) => order(a) - order(b))) {
      out.push(`- **${it.type}** · \`${appLabel(it.app)}\` — **${it.title}**${it.detail ? `  \n  ${it.detail}` : ''}`)
    }
    out.push('')
  }
  return out.join('\n')
}

const allReleases = readJson(path.join(NOTES, 'releases.json'), [])
  .filter(r => r.version !== version)   // --no-bump re-run replaces this version's notes
const releases = [release, ...allReleases]
const header = [
  '# CSS Platform V4 — Release Notes',
  '',
  '> For **developers** (css-dev designers and css-app runtime). One section per build, newest first.',
  '> Areas: Form · Report · Dashboard · CView · Other. Also in css-dev → **Release Notes**.',
  '',
].join('\n')
const readme = header + '\n' + releases.map(releaseMd).join('\n')

if (DRY) {
  console.log(`[release] DRY RUN — version ${current} → ${version}; ${items.length} item(s) (${commitCount} from git since ${state.lastBuildCommit || 'never'})\n`)
  console.log(releaseMd(release))
  process.exit(0)
}

for (const d of PKG_DIRS) {
  if (NO_BUMP) break
  const ok = bumpFile(path.join(ROOT, d, 'package.json'), current, version)
  bumpFile(path.join(ROOT, d, 'package-lock.json'), current, version, 15)
  if (!ok) console.warn(`[release] ${d}/package.json was not ${current} — left as it is`)
}
fs.mkdirSync(NOTES, { recursive: true })
fs.writeFileSync(path.join(NOTES, `v${version}.md`), header + '\n' + releaseMd(release), 'utf8')
fs.writeFileSync(path.join(NOTES, 'README.md'), readme, 'utf8')
writeJson(path.join(NOTES, 'releases.json'), releases)
writeJson(path.join(ROOT, 'css-dev', 'src', 'releaseNotes.json'), releases)
writeJson(path.join(NOTES, 'unreleased.json'), { items: [] })
writeJson(path.join(NOTES, 'build-state.json'), { version, lastBuildCommit: head, builtAt: new Date().toISOString() })
console.log(`[release] v${version} — ${items.length} note(s) (${commitCount} from git) → release-notes/v${version}.md`)
