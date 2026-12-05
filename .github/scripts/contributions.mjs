// Draws my contribution graph as two SVGs (light and dark), from exactly what my profile shows. Run by
// .github/workflows/contributions.yml.
//
//   GITHUB_TOKEN=... LOGIN=arav7781 node .github/scripts/contributions.mjs   ->  dist/contributions*.svg
//
// It reads the graph my profile page itself loads (github.com/users/<login>/contributions): the same
// days, levels and total a visitor sees. The GraphQL API's calendar is the fallback: it can date a
// contribution a day apart from the profile, so it is only used if the page cannot be read, or reads
// as something other than a year of days adding up to its own total.

import { mkdirSync, writeFileSync } from "node:fs"

const login = process.env.LOGIN
const token = process.env.GITHUB_TOKEN
if (!login) throw new Error("set LOGIN")

/** One day: its date, which day of the week (0 is Sunday), how many contributions, and its level 0..4. */
async function fromProfile() {
  const res = await fetch(`https://github.com/users/${login}/contributions`, { headers: { "User-Agent": "contribution-map", Accept: "text/html" } })
  if (!res.ok) throw new Error(`the profile graph said ${res.status}`)
  const html = await res.text()
  const counts = new Map()
  for (const m of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>([\s\S]*?)<\/tool-tip>/g)) {
    const n = /^\s*(\d[\d,]*|No) contribution/.exec(m[2])
    if (n) counts.set(m[1], n[1] === "No" ? 0 : Number(n[1].replace(/,/g, "")))
  }
  const days = []
  for (const m of html.matchAll(/<td\b[^>]*\bdata-date="(\d{4}-\d\d-\d\d)"[^>]*>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[0])?.[1]
    const level = Number(/\bdata-level="([0-4])"/.exec(m[0])?.[1])
    if (!id || Number.isNaN(level) || !counts.has(id)) continue
    days.push({ date: m[1], level, count: counts.get(id) })
  }
  const heading = /id="js-contribution-activity-description"[^>]*>([\s\S]*?)<\/h2>/.exec(html)
  const total = Number(/([\d,]+)\s+contributions?/.exec(heading?.[1].replace(/<[^>]+>/g, " ") ?? "")?.[1].replace(/,/g, ""))
  const sum = days.reduce((a, d) => a + d.count, 0)
  if (days.length < 360 || Number.isNaN(total) || sum !== total) throw new Error(`the profile graph read as ${days.length} days adding up to ${sum}, against a total of ${total}`)
  return { total, days, source: "profile" }
}

async function fromApi() {
  if (!token) throw new Error("set GITHUB_TOKEN for the API")
  const query = `query ($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "contribution-map" },
    body: JSON.stringify({ query, variables: { login } }),
  })
  const json = await res.json()
  if (!res.ok || json.errors) throw new Error(`GitHub said ${res.status}: ${JSON.stringify(json.errors ?? json)}`)
  const cal = json.data.user.contributionsCollection.contributionCalendar
  const LEVELS = ["NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"]
  const days = cal.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, level: Math.max(0, LEVELS.indexOf(d.contributionLevel)), count: d.contributionCount })))
  return { total: cal.totalContributions, days, source: "api" }
}

let data
try {
  data = await fromProfile()
} catch (err) {
  console.warn(`falling back to the API: ${err.message}`)
  data = await fromApi()
}

// the days, in columns of weeks from Sunday to Saturday, as the profile lays them out
data.days.sort((a, b) => a.date.localeCompare(b.date))
const dayOf = (date) => new Date(`${date}T00:00:00Z`)
const firstSunday = dayOf(data.days[0].date)
firstSunday.setUTCDate(firstSunday.getUTCDate() - firstSunday.getUTCDay())
const weeks = []
for (const d of data.days) {
  const weekday = dayOf(d.date).getUTCDay()
  const w = Math.round((dayOf(d.date) - firstSunday) / 86400000 - weekday) / 7
  ;(weeks[w] ??= { days: [] }).days.push({ ...d, weekday })
}
const calendar = { total: data.total, weeks: weeks.filter(Boolean) }

// GitHub's own colours for the graph (Primer's contribution colours), by level
const THEMES = {
  light: { cells: ["#eff2f5", "#aceebb", "#4ac26b", "#2da44e", "#116329"], edge: "rgba(31,35,40,0.06)", ink: "#1f2328", muted: "#59636e" },
  dark: { cells: ["#151b23", "#033a16", "#196c2e", "#2ea043", "#56d364"], edge: "rgba(240,246,252,0.06)", ink: "#f0f6fc", muted: "#9198a1" },
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const CELL = 10
const PITCH = 13 // a cell and the gap after it
const LEFT = 30 // room for the weekday names
const TOP = 48 // under the title and the month names
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif`

function draw(theme) {
  const t = THEMES[theme]
  const weeks = calendar.weeks
  const width = LEFT + weeks.length * PITCH
  const gridBottom = TOP + 7 * PITCH
  const height = gridBottom + 28
  const out = []

  // the months, over the week each one starts in; one too close to the next is left out, as GitHub does
  let months = []
  weeks.forEach((w, i) => {
    const m = Number(w.days[0].date.slice(5, 7)) - 1
    if (i === 0 || m !== months[months.length - 1].m) months.push({ m, i })
  })
  months = months.filter((x, k) => !months[k + 1] || months[k + 1].i - x.i >= 3)
  for (const { m, i } of months) out.push(`<text x="${LEFT + i * PITCH}" y="${TOP - 8}" class="l">${MONTHS[m]}</text>`)
  for (const [row, name] of [[1, "Mon"], [3, "Wed"], [5, "Fri"]]) out.push(`<text x="0" y="${TOP + row * PITCH + 9}" class="l">${name}</text>`)

  // the days: each comes up in turn, from left to right, the first time the image is shown
  weeks.forEach((w, i) => {
    for (const d of w.days) {
      const delay = i * 14 + d.weekday * 8
      out.push(`<rect class="d" x="${LEFT + i * PITCH}" y="${TOP + d.weekday * PITCH}" width="${CELL}" height="${CELL}" rx="2" fill="${t.cells[d.level]}" style="animation-delay:${delay}ms"><title>${d.count} on ${d.date}</title></rect>`)
    }
  })

  // the legend, and when this was drawn
  const updated = new Date().toUTCString().replace(/:\d\d GMT$/, " UTC").replace(/^\w+, /, "")
  out.push(`<text x="${LEFT}" y="${gridBottom + 18}" class="m">Updated ${updated}</text>`)
  const legendRight = width - 2
  const moreX = legendRight - 26
  const cellsX = moreX - 6 - 5 * PITCH
  out.push(`<text x="${cellsX - 6}" y="${gridBottom + 18}" class="m" text-anchor="end">Less</text>`)
  t.cells.forEach((c, k) => out.push(`<rect x="${cellsX + k * PITCH}" y="${gridBottom + 9}" width="${CELL}" height="${CELL}" rx="2" fill="${c}" class="e"/>`))
  out.push(`<text x="${moreX}" y="${gridBottom + 18}" class="m">More</text>`)

  const total = `${calendar.total.toLocaleString("en-US")} contributions in the last year`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${total}">
<style>
text{font-family:${FONT};fill:${t.ink}}
.t{font-size:15px}
.l{font-size:10px}
.m{font-size:10px;fill:${t.muted}}
.d,.e{stroke:${t.edge};stroke-width:1}
.d{transform-box:fill-box;transform-origin:center;animation:in .45s cubic-bezier(.2,.8,.2,1) backwards}
@keyframes in{from{opacity:0;transform:scale(.3)}}
@media (prefers-reduced-motion:reduce){.d{animation:none}}
</style>
<text x="0" y="16" class="t">${total}</text>
${out.join("\n")}
</svg>
`
}

mkdirSync("dist", { recursive: true })
writeFileSync("dist/contributions.svg", draw("light"))
writeFileSync("dist/contributions-dark.svg", draw("dark"))
console.log(`${login}: ${calendar.total} contributions over ${calendar.weeks.length} weeks, from the ${data.source}, drawn`)
