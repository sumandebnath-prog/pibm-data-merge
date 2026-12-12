import './style.css'

if (new URL(location.href).searchParams.has('proofreading')) {
  const { startWorkspace } = await import('./review/workspace.js')
  startWorkspace()
} else {
  await import('./main.js')
}
