const appNames = {
  applicationframehost: 'Windows App Host',
  chrome: 'Google Chrome',
  code: 'Visual Studio Code',
  'code-insiders': 'VS Code Insiders',
  devenv: 'Visual Studio',
  discord: 'Discord',
  excel: 'Microsoft Excel',
  explorer: 'File Explorer',
  firefox: 'Mozilla Firefox',
  msedge: 'Microsoft Edge',
  notepad: 'Notepad',
  'notepad++': 'Notepad++',
  outlook: 'Microsoft Outlook',
  powerpnt: 'Microsoft PowerPoint',
  powershell: 'Windows PowerShell',
  pwsh: 'PowerShell',
  slack: 'Slack',
  teams: 'Microsoft Teams',
  'ms-teams': 'Microsoft Teams',
  windowsterminal: 'Windows Terminal',
  winword: 'Microsoft Word',
}

export function appLabel(executable) {
  const name = executable.replace(/\.exe$/i, '')
  return Object.hasOwn(appNames, name.toLowerCase())
    ? appNames[name.toLowerCase()]
    : name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[-_]+/g, ' ').trim().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) || executable
}

export function formatDuration(seconds) {
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const remaining = total % 60
  if (total === 0 && seconds > 0) return '<1s'
  return [hours && `${hours}h`, minutes && `${minutes}m`, (remaining || !total) && `${remaining}s`]
    .filter(Boolean).join(' ')
}

const isDuration = (value) => Number.isFinite(value) && value >= 0

export function parseUsage(data) {
  if (!data || typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)
    || Number.isNaN(Date.parse(data.date)) || !isDuration(data.total_active_seconds)
    || !Array.isArray(data.applications)
    || !data.applications.every((app) => app && typeof app.app_name === 'string'
      && app.app_name.trim() && isDuration(app.duration_seconds))) {
    throw new Error('Unexpected analytics response')
  }
  return {
    date: data.date,
    total: data.total_active_seconds,
    apps: data.applications.map(({ app_name, duration_seconds }) => ({
      id: app_name, name: appLabel(app_name), seconds: duration_seconds,
    })).sort((a, b) => b.seconds - a.seconds),
  }
}
