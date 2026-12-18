// Builds the app (electron-vite build → out/) and starts the built app. No installer, no .exe: the Electron
// from node_modules runs out/main/index.js (package.json "main").
// Usage: npm run app                (your real profile %APPDATA%\civitai-night-harvest and your real library)
//        npm run app -- --hidden    (arguments after -- go to the app; --hidden starts in the tray)
// The command waits until the app quits. NIGHT_HARVEST_PROFILE_DIR, when set, starts the app on that isolated
// profile instead; the first line printed after the build names the profile.
const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')

function fail(message) {
  console.error(`[app] ${message}`)
  process.exit(1)
}

const electronVite = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
if (!fs.existsSync(electronVite)) fail('node_modules is missing: run "npm run setup" in this folder first (or start Night Harvest.cmd).')

const build = spawnSync(process.execPath, [electronVite, 'build'], { cwd: root, stdio: 'inherit' })
if (build.status !== 0) fail(`Build failed (exit ${build.status ?? build.signal}); the app was not started.`)
if (!fs.existsSync(path.join(root, 'out', 'main', 'index.js'))) fail('Build left no out/main/index.js; the app was not started.')

const env = { ...process.env }
// Either one would break the built app: plain Node instead of Electron, or the dev server instead of out/renderer.
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL

const isolated = env.NIGHT_HARVEST_PROFILE_DIR?.trim()
const appData = env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming')
console.log(isolated
  ? `[app] Isolated profile: ${path.resolve(isolated)}`
  : `[app] Profile: ${path.join(appData, 'civitai-night-harvest')} (your real library)`)

const electronBin = require(path.join(root, 'node_modules', 'electron'))
const child = spawn(electronBin, [root, ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' })
child.on('error', (err) => fail(`Could not start Electron: ${err.message}`))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
