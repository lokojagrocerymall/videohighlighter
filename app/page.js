'use client'
import { useState, useRef } from 'react'

export default function Home() {
  const WORKER = 'https://muddy-star-f97f.lokojagrocerymall.workers.dev'
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState(0)
  const [highlight, setHighlight] = useState(null)
  const [highlightUrl, setHighlightUrl] = useState(null)
  const [transcriptPreview, setTranscriptPreview] = useState('')
  const [readyClips, setReadyClips] = useState(null)
  const [needLowMemoryTap, setNeedLowMemoryTap] = useState(false)
  const ref = useRef({ paused: false, uploadedParts: [], uploadId: '', key: '', nextPart: 0, fileCopy: null, fileName: '', duration: 0, totalMins: 0, skipped: 0 })

  function formatSize(b) {
    if (b >= 1024**3) return (b/1024**3).toFixed(2)+' GB'
    return (b/1024/1024).toFixed(1)+' MB'
  }

  // FIX 1: Remove Whisper hallucinations - repeated same word = music/singing, not speech
  function cleanTranscriptText(text) {
    if (!text) return ''
    const words = text.trim().split(/\s+/).filter(Boolean)
    if (words.length < 5) return text
    const counts = {}
    for (const w of words) { const k = w.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g,''); counts[k] = (counts[k] || 0) + 1 }
    const maxCount = Math.max(...Object.values(counts))
    const uniqueRatio = Object.keys(counts).length / words.length
    // Same word >40% of chunk, or <20% unique words = hallucination
    if (maxCount / words.length > 0.4 || uniqueRatio < 0.2) {
      return '[singing / music / shouting - no clear words, high energy]'
    }
    return text
  }

  // FIX 2: Measure loudness / energy per chunk - loud = likely highlight for church videos
  function energyLabel(audioBuffer, startSec, endSec) {
    try {
      const sr = audioBuffer.sampleRate
      const ch = audioBuffer.getChannelData(0)
      const s0 = Math.floor(startSec * sr)
      const s1 = Math.min(Math.floor(endSec * sr), ch.length)
      let sum = 0, n = 0
      const step = Math.max(1, Math.floor((s1 - s0) / 2000))
      for (let i = s0; i < s1; i += step) { sum += ch[i] * ch[i]; n++ }
      const rms = Math.sqrt(sum / Math.max(1, n))
      if (rms > 0.12) return 'HIGH'
      if (rms > 0.05) return 'MED'
      return 'LOW'
    } catch { return 'MED' }
  }

  // FIX 3: Expand clips if AI gave too short a highlight
  function expandClipsToTarget(clips, duration) {
    if (!clips.length) return clips
    // Target: 15% of video, min 90s, max 180s
    const target = Math.min(180, Math.max(90, Math.round(duration * 0.15)))
    let sorted = [...clips].sort((a, b) => a.start - b.start)
    // First, expand each clip to at least 35s, max 60s, without overlapping
    sorted = sorted.map((c, idx) => {
      let start = c.start
      let end = c.end
      const want = 40
      if (end - start < want) {
        const extra = want - (end - start)
        start = Math.max(0, start - Math.floor(extra / 2))
        end = Math.min(duration, end + Math.ceil(extra / 2))
        // Avoid overlap with previous
        if (idx > 0 && start < sorted[idx-1].end + 2) start = sorted[idx-1].end + 2
        if (idx > 0 && start >= end) { start = sorted[idx-1].end + 2; end = start + 20 }
      }
      return { start: Math.floor(start), end: Math.floor(end) }
    })
    let total = sorted.reduce((s, c) => s + (c.end - c.start), 0)
    // If still short, add extra clips in gaps (every ~1/5 of video) until target reached
    if (total < target) {
      const needed = target - total
      const addCount = Math.ceil(needed / 40)
      for (let k = 0; k < addCount; k++) {
        const pos = Math.floor(duration * (k + 1) / (addCount + 1))
        const nc = { start: pos, end: Math.min(duration, pos + 40) }
        const overlaps = sorted.some(c => !(nc.end < c.start - 5 || nc.start > c.end + 5))
        if (!overlaps) sorted.push(nc)
      }
      sorted.sort((a, b) => a.start - b.start)
    }
    return sorted
  }

  async function handleFileSelect(e) {
    const picked = e.target.files[0]
    if (!picked) return
    setFile(picked)
    setProgress(0)
    setStatus('')
    setHighlightUrl(null)
    setReadyClips(null)
    setNeedLowMemoryTap(false)
    setStatus('Locking file in... do not leave this page.')
    try {
      const buf = await picked.arrayBuffer()
      const copy = new Blob([buf], { type: picked.type || 'video/mp4' })
      ref.current.fileCopy = copy
      ref.current.fileName = picked.name
      setStatus('File locked in ✅ Ready. Tap Generate Highlight.')
    } catch (err) {
      ref.current.fileCopy = null
      setStatus('Could not lock file. Pick it again from Gallery (not from Drive / Recent) and tap Generate right away. ' + err.message)
    }
  }

  function getWorkingFile() {
    return ref.current.fileCopy || file
  }

  async function handleUpload() {
    const workingFile = getWorkingFile()
    if (!workingFile) return alert('Choose a video first')
    try {
      try { await navigator.wakeLock?.request('screen') } catch {}
      const name = ref.current.fileName || file?.name || 'video.mp4'
      const key = Date.now() + '-' + name.replace(/[^a-zA-Z0-9.-]/g,'_')
      setStatus('Starting upload...')
      setProgress(0)
      const r = await fetch(`${WORKER}/start?key=${encodeURIComponent(key)}`, { method:'POST' })
      const data = await r.json()
      if (!r.ok || !data.uploadId) {
        setStatus('ERROR: ' + (data.error || 'Start failed'))
        return
      }
      ref.current = { ...ref.current, paused:false, uploadedParts:[], uploadId: data.uploadId, key, nextPart: 0 }
      await uploadParts(workingFile, data.uploadId, key, 0, [])
    } catch (e) { setStatus('ERROR: ' + e.message) }
  }

  async function uploadParts(file, uploadId, key, startPart, doneParts) {
    try {
      const CHUNK = 5*1024*1024
      const totalParts = Math.ceil(file.size / CHUNK)
      let parts = [...doneParts]
      for (let i = startPart; i < totalParts; i++) {
        if (ref.current.paused) {
          ref.current.uploadedParts = parts
          ref.current.nextPart = i
          setStatus(`Paused Upload at ${Math.round((i/totalParts)*100)}%. Tap Resume Upload.`)
          return
        }
        const start = i * CHUNK
        const end = Math.min(start + CHUNK, file.size)
        const chunk = file.slice(start, end)
        const partNumber = i + 1
        let etag = null
        let attempt = 0
        while (!etag && attempt < 3) {
          attempt++
          try {
            setStatus(`Uploading part ${partNumber}/${totalParts} (try ${attempt}/3)`)
            const res = await fetch(`${WORKER}/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`, { method:'POST', body: chunk })
            const d = await res.json()
            if (!res.ok || !d.etag) throw new Error('PUT ' + res.status)
            etag = d.etag
          } catch (err) {
            if (attempt >= 3) {
              setStatus(`Upload stopped: Part ${partNumber} failed 3 times. This upload has expired. Tap "Upload & Get Highlight" to start a fresh upload. Do NOT tap Resume Upload.`)
              ref.current.uploadId = ''
              ref.current.key = ''
              return
            }
            const wait = Math.min(10000, 2000 * attempt)
            setStatus(`Part ${partNumber} failed. Retrying in ${wait/1000}s... (try ${attempt}/3)`)
            await new Promise(r => setTimeout(r, wait))
          }
        }
        if (!etag) return
        parts.push({ ETag: etag, PartNumber: partNumber })
        ref.current.uploadedParts = parts
        ref.current.nextPart = i + 1
        const pct = Math.round(((i+1)/totalParts)*100)
        setProgress(pct)
        setStatus(`Uploading: ${formatSize(end)} / ${formatSize(file.size)} - ${pct}%`)
      }
      const c = await fetch(`${WORKER}/complete?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ parts }) })
      const cData = await c.json()
      if (!c.ok) { setStatus('ERROR completing: ' + (cData.error || 'Failed')); return }
      setStatus('Done! Uploaded to R2.')
      setProgress(100)
      setHighlight(key)
    } catch (e) { setStatus('ERROR: ' + e.message) }
  }

  function handlePause() {
    if (!ref.current.uploadId) {
      setStatus('No upload running to pause.')
      return
    }
    ref.current.paused = true
    setStatus('Pausing Upload...')
  }

  function handleResume() {
    if (!ref.current.uploadId || !ref.current.key) {
      setStatus('No upload to resume. If Generate failed, tap Generate Highlight again - not Resume Upload.')
      return
    }
    const workingFile = getWorkingFile()
    if (!workingFile) return
    ref.current.paused = false
    setStatus('Resuming Upload...')
    uploadParts(workingFile, ref.current.uploadId, ref.current.key, ref.current.nextPart || 0, ref.current.uploadedParts || [])
  }

  function audioBufferToWav(buffer, startSec, endSec) {
    const sampleRate = buffer.sampleRate
    const startSample = Math.floor(startSec * sampleRate)
    const endSample = Math.min(Math.floor(endSec * sampleRate), buffer.length)
    const length = endSample - startSample
    const wavBuffer = new ArrayBuffer(44 + length * 2)
    const view = new DataView(wavBuffer)
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)) }
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); writeStr(8, 'WAVE')
    writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true)
    view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    writeStr(36, 'data'); view.setUint32(40, length * 2, true)
    const ch0 = buffer.getChannelData(0)
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0
    for (let i = 0; i < length; i++) {
      const s = Math.max(-1, Math.min(1, (ch0[startSample + i] + ch1[startSample + i]) / 2))
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
    }
    return new Blob([wavBuffer], { type: 'audio/wav' })
  }

  async function fetchWithTimeout(url, options, ms) {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), ms)
    try {
      const r = await fetch(url, { ...options, signal: ctrl.signal })
      return r
    } finally { clearTimeout(t) }
  }

  async function transcribeOneChunk(audioBuffer, start, duration) {
    const wav = audioBufferToWav(audioBuffer, start, Math.min(start + 30, duration))
    if (!wav || wav.size < 1000) throw new Error('Audio too small')
    const res = await fetchWithTimeout(`${WORKER}/transcribe`, { method: 'POST', body: wav }, 25000)
    const tData = await res.json()
    if (tData.error) throw new Error('Whisper: ' + tData.error)
    let text = tData.text || tData.result?.text || ''
    text = cleanTranscriptText(text)
    return text
  }

  async function transcribeViaVideo(fileCopy, duration, setStatusFn) {
    const video = document.createElement('video')
    video.muted = false
    video.playsInline = true
    video.preload = 'auto'
    video.src = URL.createObjectURL(fileCopy)
    video.style.position = 'fixed'; video.style.left = '10px'; video.style.bottom = '10px'; video.style.width = '160px'; video.style.zIndex = '9999'; video.style.background = 'black'
    document.body.appendChild(video)
    await new Promise((res) => { video.onloadedmetadata = res; setTimeout(res, 5000) })
    const stream = video.captureStream()
    const audioTracks = stream.getAudioTracks()
    if (!audioTracks.length) { video.remove(); throw new Error('No audio track found') }
    const audioOnly = new MediaStream(audioTracks)
    const results = []
    let skipped = 0
    const SEG = 300
    const totalSegs = Math.ceil(duration / SEG)
    for (let s = 0; s < totalSegs; s++) {
      const segStart = s * SEG
      const segEnd = Math.min(segStart + SEG, duration)
      setStatusFn(`Low-memory: Playing ${s+1}/${totalSegs} (${Math.round(segStart/60)}min) at 2x, then PAUSE ~1 min to transcribe. Pause is normal, do not tap.`)
      video.currentTime = segStart
      await new Promise(r => { video.onseeked = r; setTimeout(r, 800) })
      video.playbackRate = 2
      try { await video.play() } catch { video.muted = true; await video.play(); setTimeout(() => { video.muted = false }, 500) }
      const t0 = video.currentTime
      await new Promise(r => setTimeout(r, 1000))
      if (video.paused || video.currentTime === t0) {
        try { video.remove() } catch {}
        throw new Error('Video is blocked by Chrome. Tap the small video to PLAY it, then tap the Low-Memory button again.')
      }
      const rec = new MediaRecorder(audioOnly, { mimeType: 'audio/webm' })
      const chunks = []
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      const stopped = new Promise(r => rec.onstop = r)
      rec.start(250)
      const playTimeMs = ((segEnd - segStart) / 2) * 1000
      await new Promise(r => setTimeout(r, playTimeMs + 500))
      try { video.pause() } catch {}
      rec.stop()
      await stopped
      const blob = new Blob(chunks, { type: 'audio/webm' })
      let text = ''
      let ok = false
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          setStatusFn(`Transcribing ${s+1}/${totalSegs} (${Math.round(segStart/60)}min)... Video paused on purpose, please wait ~1 min.`)
          const res = await fetchWithTimeout(`${WORKER}/transcribe`, { method: 'POST', body: blob }, 90000)
          const tData = await res.json()
          if (tData.error) throw new Error('Whisper: ' + tData.error)
          text = tData.text || tData.result?.text || ''
          text = cleanTranscriptText(text)
          if (!text.trim()) throw new Error('Whisper returned empty text for this segment')
          ok = true
        } catch (e) {
          if (attempt === 1) { skipped++; text = `[singing / music / shouting - no clear words]` }
          else await new Promise(r => setTimeout(r, 1000))
        }
      }
      results.push(`\n[${segStart}s-${segEnd}s] ${text}`)
      setTranscriptPreview(results.join('').slice(-400))
    }
    try { video.remove() } catch {}
    return { transcript: results.join(''), skipped }
  }

  async function pickClips(transcript, duration) {
    setStatus('Step 3/3: Picking best moments... (up to 90s, please wait)')
    const shortTranscript = transcript.slice(0, 10000)
    const targetSeconds = Math.min(180, Math.max(90, Math.round(duration * 0.15)))
    let pickData = null
    let pickErr = null
    for (let attempt = 0; attempt < 2 && !pickData; attempt++) {
      try {
        setStatus(`Step 3/3: Picking best moments... try ${attempt+1}/2 (up to 90s) - target ${targetSeconds}s`)
        const pickRes = await fetchWithTimeout(`${WORKER}/pick`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: shortTranscript,
            targetSeconds,
            numClips: 5,
            clipSeconds: 35,
            instruction: `Pick 5 clips, each 30-40 seconds, total about ${targetSeconds} seconds. Prefer HIGH energy, clear speech, shouting, singing peaks, laughter, applause. Avoid LOW energy / silent / music-only parts if possible.`
          })
        }, 90000)
        pickData = await pickRes.json()
        if (pickData.error) throw new Error(pickData.error)
      } catch (e) {
        pickErr = e
        if (attempt === 0) await new Promise(r => setTimeout(r, 2000))
      }
    }
    if (!pickData) throw new Error('Pick failed: ' + (pickErr?.message || 'timeout'))
    let pickText = pickData.response || pickData.result?.response || JSON.stringify(pickData)
    const match = pickText.match(/\{[\s\S]*\}/)
    let clips = []
    try {
      if (match) {
        const picked = JSON.parse(match[0])
        clips = picked.clips || []
      }
    } catch {}
    if (!clips.length) {
      const third = Math.floor(duration / 3)
      clips = [
        { start: 10, end: 50 },
        { start: third, end: third + 40 },
        { start: third * 2, end: third * 2 + 40 },
      ].filter(c => c.end <= duration)
      if (!clips.length) clips = [{ start: 0, end: Math.min(40, duration) }]
    }
    // FIX: Expand to target even if Worker returns only 3 short clips
    clips = expandClipsToTarget(clips, duration)
    return clips
  }

  async function generateHighlight() {
    const workingFile = getWorkingFile()
    if (!workingFile) return alert('Choose a video first')
    try {
      setHighlightUrl(null)
      setReadyClips(null)
      setNeedLowMemoryTap(false)
      const fileCopy = workingFile
      const tmpVideo = document.createElement('video')
      tmpVideo.preload = 'metadata'
      tmpVideo.src = URL.createObjectURL(fileCopy)
      const duration = await new Promise((res) => { tmpVideo.onloadedmetadata = () => res(tmpVideo.duration || 60); setTimeout(() => res(tmpVideo.duration || 60), 5000) })
      try { URL.revokeObjectURL(tmpVideo.src) } catch {}
      const totalMins = Math.round(duration / 60)
      ref.current.duration = duration
      ref.current.totalMins = totalMins
      setStatus(`Step 1/3: Decoding audio FAST (${totalMins} mins)...`)
      const arrayBuf = await fileCopy.arrayBuffer()
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)()
      let audioBuffer = null
      try {
        audioBuffer = await audioCtx.decodeAudioData(arrayBuf)
      } catch (decodeErr) {
        try { audioCtx.close() } catch {}
        setNeedLowMemoryTap(true)
        setStatus(`Decode too big for phone memory (${totalMins} mins). Tap the ORANGE "Start Low-Memory" button below - that tap unlocks video playback.`)
        return
      }
      const dur = audioBuffer.duration || duration
      setStatus(`Decoded ${totalMins} mins! Step 2/3: Transcribing (3 at a time)...`)
      const totalChunks = Math.ceil(dur / 30)
      const results = new Array(totalChunks).fill('')
      let skipped = 0
      let done = 0
      const CONCURRENCY = 3
      for (let batchStart = 0; batchStart < totalChunks; batchStart += CONCURRENCY) {
        const batch = []
        for (let k = 0; k < CONCURRENCY && batchStart + k < totalChunks; k++) {
          const idx = batchStart + k
          const start = idx * 30
          batch.push((async () => {
            let text = ''
            let ok = false
            for (let attempt = 0; attempt < 2 && !ok; attempt++) {
              try { text = await transcribeOneChunk(audioBuffer, start, dur); ok = true }
              catch (e) { if (attempt === 1) { skipped++ } else { await new Promise(r => setTimeout(r, 800)) } }
            }
            const energy = energyLabel(audioBuffer, start, Math.min(start + 30, dur))
            results[idx] = ok ? `\n[${start}s-${start+30}s] ENERGY:${energy} ${text}` : ''
            done++
            setStatus(`Transcribing ${done}/${totalChunks} (${Math.round((done/totalChunks)*100)}% - 3 at a time)...`)
            setTranscriptPreview(results.slice(0, idx + 1).join('').slice(-400))
          })())
        }
        await Promise.all(batch)
      }
      try { audioCtx.close() } catch {}
      const transcript = results.join('')
      if (!transcript.trim()) throw new Error('No audio could be transcribed')
      const clips = await pickClips(transcript, duration)
      ref.current.skipped = skipped
      setReadyClips(clips)
      const totalSec = clips.reduce((s, c) => s + (c.end - c.start), 0)
      setStatus(`AI picked ${clips.length} clips, total ${totalSec}s. Now TAP the green Record button below.`)
    } catch (e) {
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
      console.error(e)
    }
  }

  async function startLowMemoryTranscribe() {
    const fileCopy = getWorkingFile()
    const duration = ref.current.duration
    if (!fileCopy || !duration) return alert('Tap Generate Highlight first')
    try {
      setNeedLowMemoryTap(false)
      setStatus('Low-memory mode starting from your tap - video should now MOVE...')
      const fb = await transcribeViaVideo(fileCopy, duration, (s) => setStatus(s))
      if (!fb.transcript.trim()) throw new Error('No audio could be transcribed')
      const clips = await pickClips(fb.transcript, duration)
      ref.current.skipped = fb.skipped
      setReadyClips(clips)
      const totalSec = clips.reduce((s, c) => s + (c.end - c.start), 0)
      setStatus(`AI picked ${clips.length} clips, total ${totalSec}s (low-memory mode). Now TAP the green Record button below.`)
    } catch (e) {
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
      console.error(e)
    }
  }

  async function recordHighlightNow() {
    const clipsRaw = readyClips
    const fileCopy = getWorkingFile()
    if (!clipsRaw || !fileCopy) return alert('Tap Generate Highlight first')
    try {
      const clips = [...clipsRaw].sort((a, b) => a.start - b.start)
      setHighlightUrl(null)
      setStatus('Recording ONE file... Watch the small video at bottom-left - it should be MOVING now.')
      const video = document.createElement('video')
      video.muted = false
      video.playsInline = true
      video.preload = 'auto'
      video.controls = true
      video.src = URL.createObjectURL(fileCopy)
      video.style.position = 'fixed'; video.style.left = '10px'; video.style.bottom = '10px'; video.style.width = '200px'; video.style.zIndex = '9999'; video.style.background = 'black'
      document.body.appendChild(video)
      await new Promise((res) => { video.onloadedmetadata = res; setTimeout(res, 5000) })
      const stream = video.captureStream()
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2500000 })
      const outChunks = []
      rec.ondataavailable = e => { if (e.data.size) outChunks.push(e.data) }
      const stopped = new Promise(r => rec.onstop = r)
      video.currentTime = clips[0].start
      await new Promise(r => { video.onseeked = r; setTimeout(r, 800) })
      video.playbackRate = 1
      try { await video.play() } catch { video.muted = true; await video.play(); setTimeout(() => { video.muted = false }, 500) }
      const t0 = video.currentTime
      await new Promise(r => setTimeout(r, 1000))
      if (video.paused || video.currentTime === t0) {
        try { video.remove() } catch {}
        setStatus('Video is still blocked by Chrome. Tap the small video at bottom-left to PLAY it, then tap Record again.')
        return
      }
      await new Promise(r => setTimeout(r, 300))
      rec.start(250)
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i]
        const clipLen = c.end - c.start
        if (i > 0) {
          const gapSec = c.start - clips[i-1].end
          setStatus(`Fast-forwarding ${Math.round(gapSec)}s to clip ${i+1}/${clips.length} at 8x (not recording gap)...`)
          try { if (rec.state === 'recording') rec.pause() } catch {}
          video.playbackRate = 8
          if (video.paused) { try { await video.play() } catch {} }
          await new Promise(r => {
            const check = () => {
              if (video.currentTime >= c.start - 0.2 || video.ended) { r() }
              else setTimeout(check, 100)
            }
            check()
          })
          video.playbackRate = 1
          await new Promise(r => setTimeout(r, 300))
          if (video.currentTime < c.start) {
            await new Promise(r => {
              const check = () => {
                if (video.currentTime >= c.start) { r() }
                else setTimeout(check, 100)
              }
              check()
            })
          }
          try { if (rec.state === 'paused') rec.resume() } catch {}
          await new Promise(r => setTimeout(r, 200))
          setStatus(`Recording highlight clip ${i+1}/${clips.length} (${Math.round(c.start)}s)...`)
        } else {
          setStatus(`Recording highlight clip ${i+1}/${clips.length} (${Math.round(c.start)}s)...`)
        }
        await new Promise(r => {
          const startedAt = Date.now()
          const maxWait = (clipLen + 10) * 1000
          const check = () => {
            if (video.currentTime >= c.end || video.ended) { r() }
            else if (Date.now() - startedAt > maxWait) { r() }
            else setTimeout(check, 200)
          }
          check()
        })
      }
      try { if (rec.state !== 'inactive') rec.stop() } catch {}
      await stopped
      try { video.pause(); video.remove() } catch {}
      const url = URL.createObjectURL(new Blob(outChunks, { type: 'video/webm' }))
      setHighlightUrl(url)
      setStatus(`Done! ONE highlight file - ${clips.length} clips. No seeks after Clip 1, so no drift. Skipped ${ref.current.skipped || 0} bad chunks.`)
    } catch (e) {
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
      console.error(e)
    }
  }

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize:13, color:'#555' }}>Big files need 3 taps: 1) Generate, 2) Start Low-Memory, 3) Record. Each tap unlocks video playback.</p>
      <input type="file" accept="video/*" onChange={handleFileSelect} />
      {file && <p style={{fontSize:14}}>Selected: {file.name} - {formatSize(file.size)}</p>}
      <br/>
      <button onClick={handleUpload} style={{ padding:'12px 20px', background:'black', color:'white', borderRadius:8, border:'none', marginRight:8 }}>Upload & Get Highlight</button>
      <button onClick={handlePause} style={{ padding:'12px 16px', background:'#eee', borderRadius:8, border:'none', marginRight:8 }}>Pause Upload</button>
      <button onClick={handleResume} style={{ padding:'12px 16px', background:'#0a7', color:'white', borderRadius:8, border:'none' }}>Resume Upload</button>
      <br/><br/>
      <button onClick={generateHighlight} style={{ padding:'14px 20px', background:'#6a0dad', color:'white', borderRadius:8, border:'none', width:'100%', fontSize:16, fontWeight:'bold' }}>Generate Highlight ✨</button>
      {needLowMemoryTap && (
        <button onClick={startLowMemoryTranscribe} style={{ padding:'16px 20px', background:'#e67e00', color:'white', borderRadius:8, border:'none', width:'100%', fontSize:18, fontWeight:'bold', marginTop:10 }}>▶️ Start Low-Memory Transcribe</button>
      )}
      {readyClips && (
        <button onClick={recordHighlightNow} style={{ padding:'16px 20px', background:'#0a7', color:'white', borderRadius:8, border:'none', width:'100%', fontSize:18, fontWeight:'bold', marginTop:10 }}>▶️ Record Highlight Now</button>
      )}
      <p>{status}</p>
      {transcriptPreview && <p style={{fontSize:12, background:'#f5f5f5', padding:10, borderRadius:8}}>Transcript: {transcriptPreview}...</p>}
      {progress>0 && <div style={{background:'#eee', height:12, borderRadius:6}}><div style={{width:`${progress}%`, background:'black', height:12, borderRadius:6}} /></div>}
      {progress>0 && <p>{progress}% uploaded</p>}
      {highlight && <p style={{fontSize:13, color:'green'}}>Saved in R2 as: {highlight}</p>}
      {highlightUrl && (
        <div style={{marginTop:20}}>
          <h3>Your Highlight - ONE file:</h3>
          <video src={highlightUrl} controls style={{width:'100%', borderRadius:10}} />
          <br/>
          <a href={highlightUrl} download="highlight.webm" style={{display:'inline-block', marginTop:10, padding:'12px 20px', background:'black', color:'white', borderRadius:8, textDecoration:'none'}}>Download Highlight ⬇️</a>
        </div>
      )}
    </div>
  )
}
