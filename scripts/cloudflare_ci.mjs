import { readFileSync, appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export function deploymentPlan(branch, origin) {
  const preview = branch !== 'main'
  const alias = `branch-${createHash('sha256').update(branch).digest('hex').slice(0, 16)}`
  const url = new URL(origin)
  if (preview) url.hostname = `${alias}-${url.hostname}`
  return { preview, alias, url: url.origin }
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'] })
    let output = ''
    child.stdout.on('data', data => { process.stdout.write(data); output += data })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve(output) : reject(new Error(`${command}: ${code}`)))
  })
}

async function status(state, targetUrl) {
  const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/statuses/${process.env.GITHUB_SHA}`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ state, context: 'cloudflare/tanitani-online', target_url: targetUrl }),
  })
  if (!response.ok) throw new Error(`GitHub deployment status: ${response.status}`)
}

async function main() {
  const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
  if (process.argv[2] === 'failure') return status('failure', runUrl)
  if (process.argv[2] === 'pending') return status('pending', runUrl)
  if (!process.env.CLOUDFLARE_API_TOKEN) throw new Error('Missing CLOUDFLARE_API_TOKEN repository secret')
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''))
  const plan = deploymentPlan(process.env.GITHUB_REF_NAME, config.vars.PUBLIC_ORIGIN)
  const env = { ...process.env, CONTEXT: 'deploy-preview', NEXT_PUBLIC_SITE_URL: plan.url }
  await run('npm', ['run', 'cloudflare:build'], env)
  await run('npm', ['test'], env)
  await run('npx', ['tsc', '--noEmit'], env)
  await run('npm', ['run', 'lint'], env)
  const args = plan.preview
    ? ['opennextjs-cloudflare', 'upload', '--preview-alias', plan.alias]
    : ['opennextjs-cloudflare', 'deploy']
  const output = await run('npx', args, env)
  if (!output.includes(plan.url)) throw new Error('Cloudflare did not confirm the expected deployment URL')
  await status('success', plan.url)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${plan.url}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
