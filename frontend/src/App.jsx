import { useEffect, useMemo, useRef, useState } from 'react'

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api'
const MASCOT_SRC = '/mascot.png'

const EMPTY_FORM = {
  name: '',
  type: 'medications',
  time: '',
  frequency: 'daily',
  notes: '',
  status: 'pending',
}

const TYPE_OPTIONS = ['medications', 'hydration', 'exercise', 'appointments', 'other']

const AI_ADD_PLACEHOLDER = 'Example: I take amoxicillin twice a day for 7 days and vitamin D every morning.'
const AI_DELETE_PLACEHOLDER = "Example: My doctor said I don't need amoxicillin anymore. Please remove it from my schedule."

const PAGE_OPTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'today', label: "Today's Plan" },
  { id: 'add', label: 'Add to Schedule' },
  { id: 'ai', label: 'AI Planner' },
  { id: 'upcoming', label: 'Upcoming' },
]

function toLocalDatetimeValue(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function toInputDatetime(iso) {
  const date = new Date(iso)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

function formatType(raw) {
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

function parseTimeToLocalDatetime(timeText) {
  if (!timeText) return toLocalDatetimeValue()
  const date = new Date()
  const raw = String(timeText).trim()

  if (/^\d{4}-\d{2}-\d{2}t/i.test(raw) || /^\d{4}-\d{2}-\d{2}\s/i.test(raw)) {
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) {
      return toLocalDatetimeValue(parsed)
    }
  }

  const normalized = raw.toLowerCase()
  const ampmMatch = normalized.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/)
  const twentyFourMatch = normalized.match(/^(\d{1,2}):(\d{2})$/)

  let hour = 9
  let minute = 0

  if (ampmMatch) {
    hour = Number(ampmMatch[1])
    minute = Number(ampmMatch[2] || '0')
    const ampm = ampmMatch[3]
    if (ampm === 'am') {
      hour = hour === 12 ? 0 : hour
    } else {
      hour = hour === 12 ? 12 : hour + 12
    }
  } else if (twentyFourMatch) {
    hour = Number(twentyFourMatch[1])
    minute = Number(twentyFourMatch[2])
  }

  date.setHours(hour, minute, 0, 0)
  return toLocalDatetimeValue(date)
}

function normalizeGeneratedType(rawType) {
  if (!rawType) return 'other'
  const value = String(rawType).toLowerCase()
  if (value === 'medication') return 'medications'
  if (value === 'appointment') return 'appointments'
  if (['medications', 'hydration', 'exercise', 'appointments', 'other'].includes(value)) return value
  return 'other'
}

function normalizeDays(value) {
  return Math.max(1, Math.min(60, Number(value) || 30))
}

function frequencyStepDays(frequency) {
  const freq = String(frequency || '').toLowerCase()
  const everyDayMatch = freq.match(/every\\s*(\\d+)\\s*day/)
  if (everyDayMatch) return Math.max(1, Number(everyDayMatch[1]))
  if (freq.includes('every 2 week') || freq.includes('biweekly')) return 14
  if (freq.includes('every week') || freq.includes('weekly')) return 7
  if (freq.includes('once today') || freq.includes('one time')) return 0
  if (freq.includes('daily') || /\bx\/day\b/.test(freq)) return 1
  if (freq.includes('once') && !freq.includes('daily')) return 0
  return 1
}

function inferPlanDays({ aiText, reminders, summary }) {
  const joined = [
    aiText || '',
    summary || '',
    ...(Array.isArray(reminders) ? reminders.flatMap((r) => [r?.frequency || '', r?.notes || '']) : []),
  ]
    .join(' ')
    .toLowerCase()

  const dayMatch = joined.match(/for\\s*(\\d+)\\s*day/)
  if (dayMatch) return normalizeDays(Number(dayMatch[1]))

  const weekMatch = joined.match(/for\\s*(\\d+)\\s*week/)
  if (weekMatch) return normalizeDays(Number(weekMatch[1]) * 7)

  if (joined.includes('for a week') || joined.includes('for one week')) return 7
  if (joined.includes('every 2 week') || joined.includes('biweekly')) return 60
  if (joined.includes('weekly') || joined.includes('every week')) return 60
  if (joined.includes('once today') || joined.includes('one time')) return 1
  if (joined.includes('daily') || /\bx\/day\b/.test(joined)) return 30

  return 30
}

function hasExplicitDatetime(value) {
  return /^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/i.test(String(value || '').trim())
}

function inferDaysFromText(text, fallback = 30) {
  const input = String(text || '').toLowerCase()
  const dayMatch = input.match(/for\s*(\d+)\s*day/)
  if (dayMatch) return normalizeDays(Number(dayMatch[1]))
  const weekMatch = input.match(/for\s*(\d+)\s*week/)
  if (weekMatch) return normalizeDays(Number(weekMatch[1]) * 7)
  if (input.includes('for a week') || input.includes('for one week')) return 7
  if (input.includes('every 2 week') || input.includes('biweekly')) return 60
  if (input.includes('weekly') || input.includes('every week')) return 60
  if (input.includes('once today') || input.includes('one time')) return 1
  return normalizeDays(fallback)
}

function inferReminderPlanDays(reminder, aiText) {
  const name = String(reminder?.name || '').toLowerCase().replace(/^take\s+/, '').trim()
  const firstWord = name.split(/\s+/).find((w) => w.length >= 3) || name
  const notesAndFreq = `${reminder?.notes || ''} ${reminder?.frequency || ''}`

  const direct = inferDaysFromText(notesAndFreq, 0)
  if (direct > 0) return direct

  const text = String(aiText || '').toLowerCase()
  if (firstWord) {
    const clauses = text.split(/,| and /g).map((c) => c.trim()).filter(Boolean)
    const matchClause = clauses.find((clause) => clause.includes(firstWord))
    if (matchClause) return inferDaysFromText(matchClause, 30)
  }

  return inferDaysFromText(text, 30)
}

function expandTemplatesForHorizon(templates, days) {
  const horizon = normalizeDays(days)
  const expanded = []
  for (const template of templates) {
    const baseLocal = parseTimeToLocalDatetime(template.time)
    const baseDate = new Date(baseLocal)
    const stepDays = frequencyStepDays(template.frequency)

    if (stepDays === 0) {
      expanded.push({ ...template, _localTime: baseLocal })
      continue
    }

    for (let offset = 0; offset < horizon; offset += stepDays) {
      const next = new Date(baseDate)
      next.setDate(baseDate.getDate() + offset)
      expanded.push({ ...template, _localTime: toLocalDatetimeValue(next) })
    }
  }
  return expanded
}

function formatDateHeading(iso) {
  const date = new Date(iso)
  return date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}

function getLocalDayKey(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function groupGeneratedByDate(items) {
  const groupsMap = new Map()
  for (const item of items) {
    const raw = item.createdAt || item.time
    const keyDate = new Date(raw)
    if (Number.isNaN(keyDate.getTime())) continue
    const dayKey = getLocalDayKey(keyDate)
    if (!groupsMap.has(dayKey)) {
      groupsMap.set(dayKey, {
        dayKey,
        title: formatDateHeading(raw),
        items: [],
      })
    }
    groupsMap.get(dayKey).items.push(item)
  }

  const groups = [...groupsMap.values()]
  groups.sort((a, b) => a.dayKey.localeCompare(b.dayKey))
  return groups
}

function buildSeriesSummary(items) {
  const map = new Map()
  for (const item of items) {
    const key = `${item.name}|${item.type}|${item.frequency}|${item.notes || ''}`
    if (!map.has(key)) {
      map.set(key, {
        key,
        name: item.name,
        type: item.type,
        frequency: item.frequency,
        notes: item.notes || '',
        ids: [],
        count: 0,
        firstAt: item.createdAt,
        lastAt: item.createdAt,
      })
    }
    const row = map.get(key)
    row.ids.push(item.id)
    row.count += 1
    if (new Date(item.createdAt) < new Date(row.firstAt)) row.firstAt = item.createdAt
    if (new Date(item.createdAt) > new Date(row.lastAt)) row.lastAt = item.createdAt
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function buildGeneratedScheduleView({ summary, warning, createdItems, action = 'create' }) {
  return {
    action,
    summary,
    warning,
    createdItems,
    reminderGroups: groupGeneratedByDate(createdItems),
    series: buildSeriesSummary(createdItems),
  }
}

function buildPlanDetails(items) {
  const safeItems = Array.isArray(items) ? items : []
  if (safeItems.length === 0) {
    return {
      count: 0,
      startDate: '',
      endDate: '',
      typeSummary: [],
      preview: [],
    }
  }

  const toTimestamp = (item) => {
    const candidates = [item?.createdAt, item?._localTime, item?.time]
    for (const value of candidates) {
      const date = new Date(value)
      if (!Number.isNaN(date.getTime())) return date.getTime()
    }
    return Number.POSITIVE_INFINITY
  }
  const toDateValue = (item) => {
    const candidates = [item?.createdAt, item?._localTime, item?.time]
    for (const value of candidates) {
      const date = new Date(value)
      if (!Number.isNaN(date.getTime())) return value
    }
    return ''
  }

  const sorted = [...safeItems].sort((a, b) => toTimestamp(a) - toTimestamp(b))
  const startDate = toDateValue(sorted[0])
  const endDate = toDateValue(sorted[sorted.length - 1])

  const typeMap = new Map()
  for (const item of safeItems) {
    const key = normalizeGeneratedType(item.type)
    typeMap.set(key, (typeMap.get(key) || 0) + 1)
  }
  const typeSummary = [...typeMap.entries()].map(([type, count]) => ({ type, count }))
  typeSummary.sort((a, b) => b.count - a.count)

  return {
    count: safeItems.length,
    startDate,
    endDate,
    typeSummary,
    preview: sorted.slice(0, 8),
  }
}

function getReminderTimingBadge(reminder) {
  if (reminder.status === 'completed') {
    return { label: 'Completed', style: 'bg-calm-50 text-calm-800 border-calm-200' }
  }

  const now = new Date()
  const when = new Date(reminder.time)
  const diffMin = Math.round((when.getTime() - now.getTime()) / 60000)

  if (diffMin < -15) {
    return { label: 'Past due', style: 'bg-ucgold-50 text-ucgold-800 border-calm-200' }
  }
  if (diffMin <= 30) {
    return { label: 'Due now', style: 'bg-ucgold-50 text-ucgold-800 border-calm-200' }
  }
  return { label: 'Later today', style: 'bg-white text-calm-800 border-calm-200' }
}

export default function App() {
  const [form, setForm] = useState({ ...EMPTY_FORM, time: toLocalDatetimeValue() })
  const [aiText, setAiText] = useState('')
  const [aiMode, setAiMode] = useState('')
  const [reminders, setReminders] = useState([])
  const [dashboard, setDashboard] = useState(null)
  const [safetyMessage, setSafetyMessage] = useState('')
  const [generatedSchedule, setGeneratedSchedule] = useState(null)
  const [pendingPlan, setPendingPlan] = useState(null)
  const [scheduleWindowDays, setScheduleWindowDays] = useState(60)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [currentPage, setCurrentPage] = useState('overview')
  const [showMascot, setShowMascot] = useState(true)
  const pendingPlanDetails = useMemo(
    () => buildPlanDetails(pendingPlan?.previewItems || pendingPlan?.items || []),
    [pendingPlan]
  )

  const pendingCount = useMemo(() => reminders.filter((r) => r.status === 'pending').length, [reminders])
  const nextUpcomingReminder = useMemo(() => {
    const now = new Date()
    return reminders
      .filter((r) => r.status === 'pending' && new Date(r.time) >= now)
      .sort((a, b) => new Date(a.time) - new Date(b.time))[0] || null
  }, [reminders])
  const futureScheduleByDay = useMemo(() => {
    const now = new Date()
    const end = new Date(now)
    end.setDate(end.getDate() + normalizeDays(scheduleWindowDays))

    const future = reminders
      .filter((r) => {
        const when = new Date(r.time)
        return when >= now && when <= end
      })
      .sort((a, b) => new Date(a.time) - new Date(b.time))

    const groups = []
    const byDay = new Map()
    for (const reminder of future) {
      const dayKey = getLocalDayKey(reminder.time)
      if (!byDay.has(dayKey)) {
        byDay.set(dayKey, { dayKey, title: formatDateHeading(reminder.time), items: [] })
      }
      byDay.get(dayKey).items.push(reminder)
    }
    for (const group of byDay.values()) groups.push(group)
    return groups
  }, [reminders, scheduleWindowDays])

  const loadAll = async () => {
    setError('')
    const [rRes, dRes] = await Promise.all([
      fetch(`${API_BASE}/reminders`),
      fetch(`${API_BASE}/dashboard`),
    ])

    if (!rRes.ok || !dRes.ok) {
      throw new Error('Unable to load your reminders. Please confirm backend is running.')
    }

    const [r, d] = await Promise.all([rRes.json(), dRes.json()])
    setReminders(r)
    setDashboard(d)
  }

  useEffect(() => {
    const init = async () => {
      try {
        await loadAll()
      } catch (e) {
        setError(e.message)
      } finally {
        setLoading(false)
      }
    }
    init()
  }, [])

  const createReminder = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/reminders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, time: form.time }),
      })
      if (!response.ok) throw new Error('Could not create reminder. Please try again.')

      setForm({ ...EMPTY_FORM, time: toLocalDatetimeValue() })
      setNotice('Reminder added successfully.')
      await loadAll()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const markCompleted = async (id) => {
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/reminders/${id}/complete`, { method: 'POST' })
      if (!response.ok) throw new Error('Could not mark reminder complete.')
      setNotice('Nice work. Reminder marked complete.')
      await loadAll()
    } catch (e) {
      setError(e.message)
    }
  }

  const updateReminder = async (id, updates) => {
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/reminders/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...updates, time: updates.time }),
      })
      if (!response.ok) throw new Error('Could not update reminder.')
      setNotice('Reminder updated.')
      await loadAll()
    } catch (e) {
      setError(e.message)
    }
  }

  const deleteReminder = async (id) => {
    setError('')
    setNotice('')
    try {
      let response = await fetch(`${API_BASE}/reminders/${id}`, { method: 'DELETE' })
      if (!response.ok) {
        response = await fetch(`${API_BASE}/reminders/${id}/delete`, { method: 'POST' })
      }
      if (!response.ok) throw new Error('Could not delete reminder. Try refreshing and restarting backend.')
      setNotice('Reminder deleted.')
      await loadAll()
    } catch (e) {
      setError(e.message)
    }
  }

  const deleteReminderById = async (id) => {
    let response = await fetch(`${API_BASE}/reminders/${id}`, { method: 'DELETE' })
    if (!response.ok) {
      response = await fetch(`${API_BASE}/reminders/${id}/delete`, { method: 'POST' })
    }
    return response.ok
  }

  const deleteGeneratedSeries = async (seriesKey) => {
    if (!generatedSchedule?.series) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const series = generatedSchedule.series.find((s) => s.key === seriesKey)
      if (!series) return
      let deleted = 0
      for (const id of series.ids) {
        if (await deleteReminderById(id)) deleted += 1
      }

      const remaining = (generatedSchedule.createdItems || []).filter((i) => !series.ids.includes(i.id))
      setGeneratedSchedule(buildGeneratedScheduleView({
        summary: generatedSchedule.summary,
        warning: generatedSchedule.warning,
        createdItems: remaining,
      }))
      await loadAll()
      setNotice(`Deleted ${deleted} reminder${deleted === 1 ? '' : 's'} from "${series.name}".`)
    } catch (e) {
      setError('Could not delete this AI series.')
    } finally {
      setBusy(false)
    }
  }

  const deleteAllGeneratedBatch = async () => {
    if (!generatedSchedule?.createdItems?.length) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      let deleted = 0
      for (const item of generatedSchedule.createdItems) {
        if (await deleteReminderById(item.id)) deleted += 1
      }
      setGeneratedSchedule(null)
      await loadAll()
      setNotice(`Deleted ${deleted} reminder${deleted === 1 ? '' : 's'} from the latest AI batch.`)
    } catch (e) {
      setError('Could not delete the AI batch.')
    } finally {
      setBusy(false)
    }
  }

  const generateFromAI = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`${API_BASE}/generate-reminders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: aiText }),
      })

      if (!response.ok) {
        let detail = `AI generation failed (${response.status}).`
        try {
          const err = await response.json()
          detail = err.detail || detail
        } catch {
          try {
            const raw = await response.text()
            if (raw) detail = `${detail} ${raw.slice(0, 180)}`
          } catch {
            // keep default detail
          }
        }
        throw new Error(detail)
      }

      const output = await response.json()
      setSafetyMessage(output.safety_message || '')
      if (output.action === 'delete') {
        const candidateItems = Array.isArray(output.candidates) ? output.candidates : []
        const normalizedCandidates = candidateItems.map((item) => ({
          id: item.id,
          name: item.name || 'Reminder',
          type: normalizeGeneratedType(item.type),
          time: formatTime(item.time),
          createdAt: item.time,
          frequency: item.frequency || 'n/a',
          notes: item.notes || '',
        }))
        setPendingPlan({
          action: 'delete',
          summary: output.summary || 'Review delete plan',
          warning: output.warning || '',
          items: normalizedCandidates,
        })
        setNotice('Review the delete summary and confirm before applying changes.')
        return
      }

      const remindersFromAI = Array.isArray(output.reminders) ? output.reminders : []
      const uniqueReminders = []
      const seen = new Set()
      for (const item of remindersFromAI) {
        const key = `${item.name}|${item.type}|${item.time}|${item.frequency}`
        if (seen.has(key)) continue
        seen.add(key)
        uniqueReminders.push(item)
      }
      const normalizedTemplates = uniqueReminders.map((item) => ({
        name: item.name,
        type: normalizeGeneratedType(item.type),
        time: item.time,
        frequency: item.frequency || 'daily',
        notes: item.notes || '',
      }))

      const explicitDateRows = normalizedTemplates.filter((item) => hasExplicitDatetime(item.time))
      const distinctDates = new Set(
        explicitDateRows.map((item) => getLocalDayKey(item.time)).filter(Boolean)
      )

      let expandedPreview = []
      if (explicitDateRows.length > 0 && distinctDates.size > 1) {
        // If AI already returned dated occurrences, use them directly.
        expandedPreview = explicitDateRows.map((item) => ({
          name: item.name,
          type: item.type,
          time: item.time,
          frequency: item.frequency,
          notes: item.notes || '',
          createdAt: item.time,
        }))
      } else {
        // Otherwise expand each routine independently so mixed durations stay accurate.
        expandedPreview = normalizedTemplates.flatMap((item) => {
          const itemDays = inferReminderPlanDays(item, aiText)
          return expandTemplatesForHorizon([item], itemDays).map((expanded) => ({
            name: expanded.name,
            type: expanded.type,
            time: expanded.time,
            frequency: expanded.frequency,
            notes: expanded.notes || '',
            createdAt: expanded._localTime,
          }))
        })
      }

      setPendingPlan({
        action: 'create',
        summary: output.summary || `I prepared ${uniqueReminders.length} reminders.`,
        warning: output.warning || '',
        items: uniqueReminders,
        previewItems: expandedPreview,
      })
      setNotice('Review the add summary and confirm before creating reminders.')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const applyPendingPlan = async () => {
    if (!pendingPlan) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (pendingPlan.action === 'delete') {
        const ids = pendingPlan.items.map((item) => item.id).filter(Boolean)
        if (ids.length === 0) {
          setNotice('No reminders matched your delete request.')
          setPendingPlan(null)
          return
        }
        const response = await fetch(`${API_BASE}/reminders/bulk-delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        })
        if (!response.ok) throw new Error('Could not apply delete request.')
        const result = await response.json()
        const deletedCount = Number(result.deleted_count || 0)
        setGeneratedSchedule(buildGeneratedScheduleView({
          summary: `Deleted ${deletedCount} reminder${deletedCount === 1 ? '' : 's'}.`,
          warning: '',
          action: 'delete',
          createdItems: pendingPlan.items,
        }))
        setPendingPlan(null)
        await loadAll()
        setNotice(`Deleted ${deletedCount} reminder${deletedCount === 1 ? '' : 's'}.`)
        return
      }

      const remindersFromAI = Array.isArray(pendingPlan.items) ? pendingPlan.items : []
      const previewExpanded = Array.isArray(pendingPlan.previewItems) ? pendingPlan.previewItems : []
      const sourceItems = previewExpanded.length > 0 ? previewExpanded : remindersFromAI
      const createdReminders = []
      const seenCreate = new Set()
      for (const item of sourceItems) {
        const explicitDatetime = item.createdAt || item._localTime || ''
        const parsedExplicit = explicitDatetime ? new Date(explicitDatetime) : null
        const resolvedTime =
          parsedExplicit && !Number.isNaN(parsedExplicit.getTime())
            ? toLocalDatetimeValue(parsedExplicit)
            : parseTimeToLocalDatetime(item.time)
        const key = `${item.name}|${item.type}|${resolvedTime}|${item.frequency}`
        if (seenCreate.has(key)) continue
        seenCreate.add(key)
        const reminderPayload = {
          name: item.name || 'Health reminder',
          type: normalizeGeneratedType(item.type),
          time: resolvedTime,
          frequency: item.frequency || 'daily',
          notes: item.notes || 'Generated by AI',
          status: 'pending',
        }

        const addRes = await fetch(`${API_BASE}/reminders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reminderPayload),
        })

        if (addRes.ok) {
          const created = await addRes.json()
          createdReminders.push({
            id: created.id,
            name: created.name,
            type: created.type,
            time: formatTime(created.time),
            createdAt: created.time,
            frequency: created.frequency,
            notes: created.notes,
          })
        }
      }

      setGeneratedSchedule(buildGeneratedScheduleView({
        summary: pendingPlan.summary || 'Generated schedule',
        warning: pendingPlan.warning || '',
        action: 'create',
        createdItems: createdReminders,
      }))
      setPendingPlan(null)
      await loadAll()
      setNotice(`Generated and synced ${createdReminders.length} reminder${createdReminders.length === 1 ? '' : 's'}.`)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-12 md:px-6 md:pb-24 md:pt-16">
      <header className="rounded-3xl border-2 border-calm-200 bg-[#123B7A] p-9 text-white shadow-xl md:p-12">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div className="max-w-3xl">
            <p className="text-sm font-semibold uppercase tracking-wider text-white/85">CareCue</p>
            <h1 className="mt-1 text-4xl font-bold leading-tight md:text-5xl">Friendly reminders for everyday health</h1>
            <p className="mt-2 text-lg text-white/95">Simple, clear, and comforting. Add reminders or let AI build them for you.</p>
          </div>
          {showMascot && (
            <div className="mx-auto w-full max-w-[220px] md:mx-0 md:max-w-[250px]">
              <img
                src={MASCOT_SRC}
                alt="CareCue mascot"
                className="h-auto w-full object-contain drop-shadow-[0_12px_22px_rgba(0,0,0,0.28)]"
                onError={() => setShowMascot(false)}
              />
            </div>
          )}
        </div>
      </header>

      {error && (
        <section className="mt-8 rounded-2xl border-2 border-calm-200 bg-ucgold-50 p-6 text-ucgold-800 shadow-md">
          <p className="text-lg font-bold">Connection issue</p>
          <p className="text-base mt-1">{error}</p>
        </section>
      )}

      {notice && (
        <section className="mt-8 rounded-2xl border-2 border-calm-200 bg-ucgold-50 p-6 text-ucgold-800 shadow-md">
          <p className="text-base font-semibold">{notice}</p>
        </section>
      )}

      {safetyMessage && (
        <section className="mt-8 rounded-2xl border-2 border-calm-200 bg-ucgold-50 p-6 text-ucgold-800 shadow-md">
          <p className="text-lg font-bold">Safety alert</p>
          <p className="text-base mt-1">{safetyMessage}</p>
        </section>
      )}

      <div className="mt-10 grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div>
          <section className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
            {PAGE_OPTIONS.map((page) => (
              <button
                key={page.id}
                type="button"
                className={`rounded-2xl border-2 px-5 py-4 text-base font-bold transition shadow-sm ${
                  currentPage === page.id
                    ? 'border-calm-200 bg-[#123B7A] text-white shadow-md'
                    : 'border-[#c9d9ff] bg-white text-calm-800 hover:border-calm-200'
                }`}
                onClick={() => setCurrentPage(page.id)}
              >
                {page.label}
              </button>
            ))}
          </section>

          {currentPage === 'overview' && (
            <section className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <Card title="Today" value={dashboard?.todays_reminders?.length ?? 0} subtitle="Tasks scheduled" />
              <Card title="Completed" value={dashboard?.completed_reminders?.length ?? 0} subtitle="Done today" />
              <Card title="Pending" value={pendingCount} subtitle="Still open" />
              <Card title="Progress" value={`${dashboard?.progress_percent ?? 0}%`} subtitle="Daily completion" />
            </section>
          )}

          {currentPage === 'today' && (
            <section className="mt-10">
              <Panel title="Today's Plan" description="Your full plan for today in time order. Edit, complete, or delete any reminder here.">
                <ReminderList reminders={dashboard?.todays_reminders ?? []} onComplete={markCompleted} onUpdate={updateReminder} onDelete={deleteReminder} emptyText="No reminders scheduled for today." />
              </Panel>
            </section>
          )}

          {currentPage === 'add' && (
            <section className="mt-10">
              <Panel title="Add to Schedule" description="Use this quick form to add one reminder.">
          <form className="space-y-4" onSubmit={createReminder}>
            <div>
              <label className="block text-base font-semibold text-calm-800 mb-1.5">Reminder name</label>
              <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" placeholder="Example: Vitamin D" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </div>

            <div>
              <label className="block text-base font-semibold text-calm-800 mb-1.5">Type</label>
              <select className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>{formatType(t)}</option>
                ))}
              </select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-base font-semibold text-calm-800 mb-1.5">Date & time</label>
                <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" type="datetime-local" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} required />
              </div>
              <div>
                <label className="block text-base font-semibold text-calm-800 mb-1.5">Frequency</label>
                <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" placeholder="daily, every 4 hours..." value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })} required />
              </div>
            </div>

            <div>
              <label className="block text-base font-semibold text-calm-800 mb-1.5">Notes (optional)</label>
              <textarea className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" rows="3" placeholder="After breakfast, with water, etc." value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </div>

            <button className="w-full rounded-2xl bg-[#123B7A] p-4 text-lg font-bold text-white shadow-md disabled:opacity-60" disabled={busy || loading}>
              {busy ? 'Saving...' : 'Add Reminder'}
            </button>
          </form>
              </Panel>
            </section>
          )}

          {currentPage === 'ai' && (
            <section className="mt-10">
              <Panel title="AI Planner" description="Describe your routine and CareCue builds reminders for you.">
            <div className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-white p-5">
              <p className="text-base font-semibold text-calm-800">What would you like to do?</p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  className={`rounded-2xl border-2 px-4 py-4 text-left transition shadow-sm hover:shadow-md ${
                    aiMode === 'add'
                      ? 'border-calm-200 bg-[#123B7A] text-white'
                      : 'border-[#c9d9ff] bg-white text-calm-800 hover:border-calm-200'
                  }`}
                  onClick={() => {
                    setAiMode('add')
                    setAiText('')
                  }}
                >
                  <p className="text-xl font-bold">Add reminders</p>
                  <p className={`text-sm mt-1 ${aiMode === 'add' ? 'text-white/90' : 'text-calm-800'}`}>
                    Create a new medication or routine plan.
                  </p>
                </button>
                <button
                  type="button"
                  className={`rounded-2xl border-2 px-4 py-4 text-left transition shadow-sm hover:shadow-md ${
                    aiMode === 'delete'
                      ? 'border-calm-200 bg-[#123B7A] text-white'
                      : 'border-[#c9d9ff] bg-white text-calm-800 hover:border-calm-200'
                  }`}
                  onClick={() => {
                    setAiMode('delete')
                    setAiText('')
                  }}
                >
                  <p className="text-xl font-bold">Delete reminders</p>
                  <p className={`text-sm mt-1 ${aiMode === 'delete' ? 'text-white/90' : 'text-calm-800'}`}>
                    Remove reminders you no longer need.
                  </p>
                </button>
              </div>
            </div>

            {aiMode && (
              <>
                <textarea
                  className="mt-4 h-32 w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg"
                  value={aiText}
                  placeholder={aiMode === 'delete' ? AI_DELETE_PLACEHOLDER : AI_ADD_PLACEHOLDER}
                  onChange={(e) => setAiText(e.target.value)}
                />
                <button className="mt-4 w-full rounded-2xl bg-[#123B7A] p-4 text-lg font-bold text-white shadow-md disabled:opacity-60" onClick={generateFromAI} disabled={busy || !aiText.trim() || loading}>
                  {busy ? 'Processing...' : aiMode === 'delete' ? 'Preview Delete Plan' : 'Preview Add Plan'}
                </button>
                <p className="mt-2 text-sm text-calm-800">
                  {aiMode === 'delete'
                    ? 'Tip: say exactly what to remove, such as a medication name or a date range.'
                    : 'Tip: include frequency and duration, e.g. "twice a day for 7 days".'}
                </p>
              </>
            )}

          {generatedSchedule && (
            <div className="mt-6 rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-white p-5 shadow-md">
              <p className="text-lg font-bold text-calm-800">{generatedSchedule.summary || 'Generated schedule'}</p>
              {generatedSchedule.warning && (
                <p className="mt-1 text-sm text-ucgold-800">AI warning: {generatedSchedule.warning}</p>
              )}
              {(() => {
                const isDeleteAction = generatedSchedule.action === 'delete'
                return (
              <div className="mt-1 rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-white p-2">
                <p className="text-base font-bold text-calm-800">AI Batch Summary</p>
                <p className="mt-1 text-sm text-calm-800">
                  {isDeleteAction ? 'Removed' : 'Added'} {(generatedSchedule.createdItems || []).length} reminders across {(generatedSchedule.reminderGroups || []).length} day{(generatedSchedule.reminderGroups || []).length === 1 ? '' : 's'}.
                </p>
                {!isDeleteAction && (
                  <>
                    <div className="mt-1 space-y-1">
                      {(generatedSchedule.series || []).map((series) => (
                        <div key={series.key} className="flex items-center justify-between rounded-lg border border-calm-200 p-1.5">
                          <div>
                            <p className="font-bold text-calm-800">{series.name}</p>
                            <p className="text-sm text-calm-800">
                              {series.type} | {series.frequency} | {series.count} reminders
                            </p>
                          </div>
                          <button
                            className="rounded-xl border-2 border-calm-200 hover:border-ucgold-400 px-4 py-2 text-sm font-bold text-ucgold-800"
                            onClick={() => deleteGeneratedSeries(series.key)}
                            disabled={busy}
                          >
                            Delete series
                          </button>
                        </div>
                      ))}
                    </div>
                    {!!generatedSchedule.createdItems?.length && (
                      <button
                        className="mt-1 w-full rounded-xl bg-[#123B7A] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                        onClick={deleteAllGeneratedBatch}
                        disabled={busy}
                      >
                        Delete all from this AI batch
                      </button>
                    )}
                  </>
                )}
              </div>
                )
              })()}
              <div className="mt-1 space-y-1">
                {(generatedSchedule.reminderGroups || []).map((group) => (
                  <div key={group.dayKey} className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-white p-2">
                    <h3 className="text-xl font-bold text-calm-800">{group.title}</h3>
                    <ul className="mt-1 space-y-1">
                      {group.items.map((item, idx) => (
                        <li key={`${group.dayKey}-${item.name}-${idx}`} className="rounded-lg border border-calm-200 p-1.5">
                          <p className="font-bold text-calm-800">{item.name}</p>
                          <div className="mt-1"><TimeBadge value={item.time} /></div>
                          <p className="mt-1 text-sm text-calm-800">{item.type} | {item.frequency}</p>
                          {item.notes && <p className="mt-1 text-sm text-calm-800">{item.notes}</p>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}
              </Panel>
            </section>
          )}

          {currentPage === 'upcoming' && (
            <section className="mt-10 space-y-8">
              <Panel title="Schedule Ahead" description="See your full schedule in advance.">
            <div className="max-w-xs">
              <label className="block text-base font-semibold text-calm-800 mb-1.5">Show schedule for</label>
              <select className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-3 text-lg" value={scheduleWindowDays} onChange={(e) => setScheduleWindowDays(Number(e.target.value))}>
                <option value={14}>Next 2 weeks</option>
                <option value={30}>Next 1 month</option>
                <option value={60}>Next 2 months</option>
              </select>
            </div>
            <ScheduleAheadList groups={futureScheduleByDay} onComplete={markCompleted} onDelete={deleteReminder} />
              </Panel>

              <Panel title="Completed Today" description="What you have already finished.">
                <ReminderList reminders={dashboard?.completed_reminders ?? []} onComplete={markCompleted} onUpdate={updateReminder} onDelete={deleteReminder} emptyText="No completed reminders yet." />
              </Panel>
            </section>
          )}
        </div>

        <aside className="xl:sticky xl:top-6 xl:self-start">
          <div className="rounded-3xl bg-white p-6 shadow-lg ring-2 ring-calm-100">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800">Always Visible</p>
            <h3 className="mt-2 text-2xl font-bold text-calm-800">Next Up</h3>
            {nextUpcomingReminder ? (
              <div className="mt-4 space-y-2 rounded-2xl bg-calm-50 p-4 ring-2 ring-calm-100">
                <p className="text-xl font-bold text-calm-800">{nextUpcomingReminder.name}</p>
                <p className="text-base font-semibold text-calm-800">{formatDateHeading(nextUpcomingReminder.time)}</p>
                <div><TimeBadge value={formatTime(nextUpcomingReminder.time)} /></div>
                <p className="text-base text-calm-800">{formatType(nextUpcomingReminder.type)}</p>
                <p className="text-sm font-semibold text-calm-800">Frequency: {nextUpcomingReminder.frequency}</p>
                {nextUpcomingReminder.notes && (
                  <p className="text-sm text-calm-800">Notes: {nextUpcomingReminder.notes}</p>
                )}
              </div>
            ) : (
              <p className="mt-4 rounded-2xl bg-calm-50 p-4 text-base font-semibold text-calm-800 ring-2 ring-calm-100">
                You have no upcoming pending reminders right now.
              </p>
            )}
          </div>
        </aside>
      </div>

      <PlanConfirmModal
        plan={pendingPlan}
        details={pendingPlanDetails}
        busy={busy}
        onAccept={applyPendingPlan}
        onDeny={() => setPendingPlan(null)}
      />
    </main>
  )
}

function PlanConfirmModal({ plan, details, busy, onAccept, onDeny }) {
  if (!plan) return null
  const sampleRows = (details.preview || []).slice(0, 5)
  const actionText = plan.action === 'delete' ? 'remove' : 'add'
  const actionLabel = plan.action === 'delete' ? 'Remove reminders' : 'Add reminders'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div className="w-full max-w-xl rounded-[1.5rem] border-2 border-calm-200 bg-white p-6 shadow-2xl">
        <p className="text-sm font-semibold uppercase tracking-wide text-calm-800">Please Confirm</p>
        <h3 className="mt-2 text-2xl font-bold text-calm-800">
          {plan.action === 'delete' ? 'Review Delete Plan' : 'Review Add Plan'}
        </h3>
        <p className="mt-3 rounded-xl bg-calm-50 px-4 py-3 text-base font-semibold text-calm-800 ring-2 ring-calm-100">
          I will {actionText} <span className="font-extrabold">{details.count}</span> reminder{details.count === 1 ? '' : 's'}.
        </p>
        <p className="mt-2 rounded-xl bg-white px-4 py-3 text-sm font-semibold text-calm-800 ring-2 ring-calm-100">{plan.summary}</p>
        {plan.warning && <p className="mt-2 text-sm text-ucgold-800">AI warning: {plan.warning}</p>}

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-white p-4 text-center ring-2 ring-calm-100 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800">What will happen</p>
            <p className={`mt-2 text-lg font-extrabold ${plan.action === 'delete' ? 'text-ucgold-800' : 'text-calm-800'}`}>{actionLabel}</p>
          </div>
          <div className="rounded-xl bg-white p-4 text-center ring-2 ring-calm-100 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800">How many</p>
            <p className="mt-2 text-3xl font-extrabold text-calm-800">{details.count}</p>
          </div>
        </div>

        {details.startDate && details.endDate && (
          <div className="mt-3 rounded-xl bg-white p-4 text-center ring-2 ring-calm-100 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800">Date Range</p>
            <p className="mt-2 text-sm font-bold text-calm-800">
              {formatDateHeading(details.startDate)} to {formatDateHeading(details.endDate)}
            </p>
          </div>
        )}

        {!!details.typeSummary.length && (
          <div className="mt-3">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800 mb-2">Reminder types</p>
            <div className="flex flex-wrap gap-2">
              {details.typeSummary.map((x) => (
                <span key={x.type} className="rounded-full bg-ucgold-50 px-4 py-2 text-sm font-bold text-ucgold-800 ring-1 ring-calm-100">
                  {formatType(x.type)}: {x.count}
                </span>
              ))}
            </div>
          </div>
        )}

        {!!sampleRows.length && (
          <div className="mt-3 rounded-xl bg-white p-4 ring-2 ring-calm-100 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-calm-800">Sample reminders</p>
            <ul className="mt-2 space-y-1.5">
              {sampleRows.map((row, idx) => (
                <li key={`${row.name}-${idx}`} className="text-sm font-semibold text-calm-800">
                  {row.name} - {formatDateHeading(row.createdAt || row.time)} at <strong>{formatTime(row.createdAt || row.time)}</strong>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-5 flex gap-3">
          <button className="flex-1 rounded-xl bg-[#123B7A] px-5 py-3 text-base font-bold text-white shadow-md transition-all disabled:opacity-60" onClick={onAccept} disabled={busy}>
            {plan.action === 'delete' ? 'Accept and Delete' : 'Accept and Add'}
          </button>
          <button className="flex-1 rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 px-5 py-3 text-base font-bold text-calm-800 bg-white hover:bg-ucgold-50 transition-all" onClick={onDeny} disabled={busy}>
            Deny
          </button>
        </div>
      </div>
    </div>
  )
}

function Panel({ title, description, children }) {
  return (
    <div className="rounded-3xl bg-calm-50 p-8 shadow-lg ring-2 ring-calm-100 md:p-10">
      <h2 className="text-3xl font-bold text-calm-800">{title}</h2>
      <p className="mt-2 text-base text-calm-800">{description}</p>
      <div className="mt-6">
        {children}
      </div>
    </div>
  )
}

function Card({ title, value, subtitle }) {
  return (
    <article className="rounded-2xl bg-calm-50 p-8 shadow-md ring-2 ring-calm-100 transition-shadow hover:shadow-lg">
      <p className="text-base font-semibold text-calm-800">{title}</p>
      <p className="mt-2 text-4xl font-bold text-calm-800">{value}</p>
      <p className="mt-1 text-sm text-calm-800">{subtitle}</p>
    </article>
  )
}

function ScheduleAheadList({ groups, onComplete, onDelete }) {
  if (!groups.length) {
    return <p className="mt-1 text-base text-calm-800">No reminders scheduled in this range.</p>
  }

  const [selectedDayKey, setSelectedDayKey] = useState(groups[0]?.dayKey || '')
  const detailsRef = useRef(null)

  useEffect(() => {
    if (!selectedDayKey || !groups.some((g) => g.dayKey === selectedDayKey)) {
      setSelectedDayKey(groups[0]?.dayKey || '')
    }
  }, [groups, selectedDayKey])

  const selectedGroup = groups.find((g) => g.dayKey === selectedDayKey) || groups[0]
  const handleSelectDate = (dayKey) => {
    setSelectedDayKey(dayKey)
    setTimeout(() => {
      detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 0)
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-calm-50 p-6 shadow-sm">
        <p className="text-base font-semibold text-calm-800 mb-3">Step 1: Pick a date</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {groups.map((group) => (
            <button
              key={group.dayKey}
              type="button"
              className={`rounded-2xl border-2 px-5 py-4 text-left transition shadow-sm hover:shadow-md ${
                group.dayKey === selectedGroup.dayKey
                  ? 'border-calm-700 bg-[#123B7A] hover:bg-[#123B7A] text-white'
                  : 'border-calm-200 bg-white text-calm-800 hover:border-calm-200'
              }`}
              onClick={() => handleSelectDate(group.dayKey)}
            >
              <p className="text-base font-bold">{group.title}</p>
              <p className={`text-sm mt-1 ${group.dayKey === selectedGroup.dayKey ? 'text-white/90' : 'text-calm-800'}`}>
                {group.items.length} reminder{group.items.length === 1 ? '' : 's'}
              </p>
            </button>
          ))}
        </div>
      </div>

      <div ref={detailsRef} className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-calm-50 p-6 shadow-sm">
        <p className="text-base font-semibold text-calm-800">Step 2: View that day’s schedule</p>
        <h3 className="mt-2 text-2xl font-bold text-calm-800">{selectedGroup.title}</h3>
        <ul className="mt-4 space-y-4">
          {selectedGroup.items.map((item) => (
            <li key={item.id} className="flex items-center justify-between rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 bg-calm-50 p-4 shadow-sm hover:shadow-md transition-shadow">
              <div>
                <p className="text-lg font-bold text-calm-800">{item.name}</p>
                <div className="mt-1"><TimeBadge value={formatTime(item.time)} /></div>
                <p className="mt-1 text-sm text-calm-800">{formatType(item.type)} | {item.frequency}</p>
              </div>
              <div className="flex items-center gap-2">
                {item.status === 'pending' ? (
                  <button className="rounded-xl bg-[#123B7A] px-4 py-2 text-sm font-bold text-white" onClick={() => onComplete(item.id)}>
                    Complete
                  </button>
                ) : (
                  <StatusPill status={item.status} />
                )}
                <button
                  className="rounded-xl border-2 border-calm-200 hover:border-ucgold-400 bg-ucgold-50 px-4 py-2 text-sm font-bold text-ucgold-800"
                  onClick={() => onDelete(item.id)}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function ReminderList({ reminders, onComplete, onUpdate, onDelete, emptyText }) {
  const [editingId, setEditingId] = useState(null)
  const [draft, setDraft] = useState(EMPTY_FORM)
  const sortedReminders = useMemo(
    () => [...reminders].sort((a, b) => new Date(a.time) - new Date(b.time)),
    [reminders]
  )

  const startEditing = (reminder) => {
    setEditingId(reminder.id)
    setDraft({
      name: reminder.name,
      type: reminder.type,
      time: toInputDatetime(reminder.time),
      frequency: reminder.frequency,
      notes: reminder.notes || '',
      status: reminder.status,
    })
  }

  const cancelEditing = () => {
    setEditingId(null)
    setDraft(EMPTY_FORM)
  }

  const saveEditing = async (id) => {
    await onUpdate(id, draft)
    cancelEditing()
  }

  if (sortedReminders.length === 0) {
    return <p className="mt-1 text-base text-calm-800">{emptyText}</p>
  }

  return (
    <ul className="space-y-4">
      {sortedReminders.map((r) => {
        const badge = getReminderTimingBadge(r)
        return (
          <li key={r.id} className="rounded-xl border-2 border-calm-200 bg-calm-50 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-5 shadow-sm hover:shadow-md transition-shadow">
            {editingId === r.id ? (
              <div className="space-y-1">
                <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                <div className="grid gap-1 sm:grid-cols-2">
                  <select className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value })}>
                    {TYPE_OPTIONS.map((t) => (
                      <option key={t} value={t}>{formatType(t)}</option>
                    ))}
                  </select>
                  <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" type="datetime-local" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  <input className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" value={draft.frequency} onChange={(e) => setDraft({ ...draft, frequency: e.target.value })} />
                  <select className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                    <option value="pending">Pending</option>
                    <option value="completed">Completed</option>
                  </select>
                </div>
                <textarea className="w-full rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 p-2 text-base" value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
                <div className="flex gap-1.5">
                  <button className="rounded-xl bg-[#123B7A] px-4 py-2 text-sm font-bold text-white" onClick={() => saveEditing(r.id)}>Save</button>
                  <button className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 px-4 py-2 text-sm font-bold text-calm-800" onClick={cancelEditing}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="mb-1">
                    <span className={`inline-block rounded-full border px-3 py-1 text-sm font-bold ${badge.style}`}>
                      {badge.label}
                    </span>
                  </div>
                  <p className="text-xl font-bold text-calm-800">{r.name}</p>
                  <div className="mt-1"><TimeBadge value={formatTime(r.time)} /></div>
                  <p className="mt-1 text-base text-calm-800">{formatType(r.type)} | {r.frequency}</p>
                  <p className="mt-0.5 text-base text-calm-800">{r.friendly_message}</p>
                  {r.notes && <p className="mt-0.5 text-sm text-calm-800">Notes: {r.notes}</p>}
                  <div className="mt-1 flex gap-1.5">
                    <button className="rounded-xl border-2 border-calm-200 focus:border-calm-200 focus:ring-2 focus:ring-calm-200 px-4 py-2 text-sm font-bold text-calm-800" onClick={() => startEditing(r)}>Edit</button>
                    <button className="rounded-xl border-2 border-calm-200 hover:border-ucgold-400 bg-ucgold-50 px-4 py-2 text-sm font-bold text-ucgold-800" onClick={() => onDelete(r.id)}>Delete</button>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  {r.status === 'pending' ? (
                    <button className="rounded-xl bg-[#123B7A] px-4 py-2 text-sm font-bold text-white" onClick={() => onComplete(r.id)}>
                      Mark complete
                    </button>
                  ) : (
                    <StatusPill status={r.status} />
                  )}
                </div>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function StatusPill({ status }) {
  const style = status === 'completed'
    ? 'bg-calm-50 text-calm-800 border-calm-200'
    : 'bg-ucgold-50 text-ucgold-800 border-calm-200'
  return <span className={`rounded-full border px-3 py-1 text-sm font-bold ${style}`}>{status}</span>
}

function TimeBadge({ value }) {
  return (
    <span className="inline-block rounded-xl bg-[#123B7A] px-4 py-2 text-xl font-extrabold tracking-wide text-white shadow-md md:text-2xl">
      {value}
    </span>
  )
}
