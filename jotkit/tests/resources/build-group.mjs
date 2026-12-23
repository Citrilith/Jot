import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const source=dirname(fileURLToPath(import.meta.url))
const root=resolve(source,'../..')
const packed=join(root,'../jot.mjs')
const cli=existsSync(packed)?packed:join(root,'../packages/compiler/dist/jotl.mjs')
const bundled=existsSync(join(root,'.offline-kit'))
const offline=bundled || process.env.CARGO_NET_OFFLINE==='true' ? ['--offline']:[]
const pathString=p=>JSON.stringify(p.replaceAll('\\','/'))
const cargo=bundled ? [...offline,'--config','source.crates-io.replace-with="jotkit-vendor"',
  '--config','source.jotkit-vendor.directory='+pathString(join(root,'vendor'))]:offline

// Each generated screen.rs is an ordinary Rust module. The group supplies
// the one native or Wasm bridge instead of linking three competing exports.
function prepare(release,observe=false) {
  const cwd=join(root,'build',(observe?'observed-':'')+(release?'session-release':'session-demo'))
  mkdirSync(cwd,{recursive:true})
  for(const id of ['home','edit','settings']){
    const args=['build',join(source,id+'.jot'),'--target','rust',
      '--out-dir',join(cwd,id),...offline]
    if(process.env.JOT_CLI) execFileSync(process.env.JOT_CLI,args,{stdio:'inherit'})
    else execFileSync(process.execPath,[cli,...args],{stdio:'inherit'})
  }
  copyFileSync(join(source,observe?'observed-group.rs':'group.rs'),join(cwd,'group.rs'))
  copyFileSync(join(root,'Cargo.lock'),join(cwd,'Cargo.lock'))
  writeFileSync(join(cwd,'main.rs'),'fn main() -> std::io::Result<()> { jotkit::run_endpoint::<jot_account_app::Account>() }\n')
  writeFileSync(join(cwd,'Cargo.toml'),`[package]
name="jot_account_app"
edition="2021"
version="0.0.0"
publish=false
autobins=false
build=false
[workspace]
[lib]
path="group.rs"
crate-type=["rlib","cdylib"]
[[bin]]
name="account"
path="main.rs"
[dependencies]
jotkit = { path = ${pathString(relative(cwd, join(root,'runtime')))}${observe?', features = ["observe-preview"]':''} }
[profile.release]
strip=true
`)
  function build(command,...args) {
    return execFileSync('cargo',[command,...cargo,...(release?['--release']:[]),...args,'--message-format=json-render-diagnostics'],{
      cwd,encoding:'utf8',stdio:['ignore','pipe','inherit'],maxBuffer:8*1024*1024,
    }).trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.reason==='compiler-artifact')
  }
  return {cwd,build}
}

export function buildArchive(target,release=false,{observe=false}={}) {
  const {build}=prepare(release,observe)
  const rows=build('rustc','--lib','--crate-type','staticlib',...(target?['--target',target]:[]))
  const archive=rows.filter(row=>row.target.name==='jot_account_app')
    .flatMap(row=>row.filenames).find(f=>f.endsWith('.a') || f.endsWith('.lib'))
  if (!archive) throw Error('Could not build the combined native archive.')
  return archive
}

export function buildGroup(release=false,{observe=false}={}) {
  const {cwd,build}=prepare(release,observe)
  const native=build('build','--bin','account').find(row=>row.target.name==='account')?.executable
  const wasm=build('build','--locked','--lib','--target','wasm32-unknown-unknown').flatMap(row=>row.filenames).find(f=>f.endsWith('.wasm'))
  if (!wasm || !native) throw Error('The combined screen group did not build.')
  return {native,wasm,cwd}
}
