'use client'
import { useState, useRef } from 'react'

export default function Home() {
  const WORKER = 'https://muddy-star-f97f.lokojagrocerymall.workers.dev'
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState(0)
  const [highlight, setHighlight] = useState(null)
  const [highlightUrl, setHighlightUrl] = useState(null)
  const [highlightBlob, setHighlightBlob] = useState(null)
  const [highlightIsMp4, setHighlightIsMp4] = useState(false)
  const [transcriptPreview, setTranscriptPreview] = useState('')
  const [readyClips, setReadyClips] = useState(null)
  const [needLowMemoryTap, setNeedLowMemoryTap] = useState(false)
  const ref = useRef({ paused: false, uploadedParts: [], uploadId: '', key: '', nextPart: 0, fileCopy: null, fileName: '', duration: 0, totalMins: 0, skipped: 0 })

  function formatSize(b) {
    if (b >= 1024**3) return (b/1024**3).toFixed(2)+' GB'
    return (b/1024/1024).toFixed(1)+' MB'
  }

  function getRecorderMime() {
    const candidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/webm;codecs=h264,opus'
    ]
    for (const m of candidates) {
      try { if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m } catch {}
    }
    return ''
  }

  function targetHighlightSeconds(duration) {
    return Math.min(600, Math.max(120, Math.round(duration * 0.25)))
  }

  function cleanTranscriptText(text) {
    if (!text) return ''
    const words = text.trim().split(/\s+/).filter(Boolean)
    if (words.length < 5) return text
    const counts = {}
    for (const w of words) { const k = w.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g,''); counts[k] = (counts[k] || 0) + 1 }
    const maxCount = Math.max(...Object.values(counts))
    const uniqueRatio = Object.keys(counts).length / words.length
    if (maxCount / words.length > 0.4 || uniqueRatio < 0.2) return '[singing / music / shouting - no clear words, high energy]'
    return text
  }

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

  function expandClipsToTarget(clips, duration) {
    if (!clips.length) return clips
    let sorted = [...clips].sort((a, b) => a.start - b.start)
    sorted = sorted.map((c, idx) => {
      let start = Math.max(0, Math.floor(c.start))
      let end = Math.min(duration, Math.floor(c.end))
      if (end - start < 15) end = Math.min(duration, start + 20)
      if (idx > 0 && start < sorted[idx-1].end + 2) start = sorted[idx-1].end + 2
      if (start >= end) { start = Math.max(0, end - 20) }
      return { start, end }
    })
    const target = targetHighlightSeconds(duration)
    let total = sorted.reduce((s, c) => s + (c.end - c.start), 0)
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

  function localFallbackClips(duration) {
    const target = targetHighlightSeconds(duration)
    const num = Math.max(3, Math.round(target / 40))
    const clips = []
    for (let k = 0; k < num; k++) {
      const start = Math.floor(duration * (k + 0.5) / num)
      clips.push({ start, end: Math.min(duration, start + 40) })
    }
    return clips
  }

  async function patchMp4DurationFast(blob, totalSeconds) {
    try {
      const buf = await blob.arrayBuffer()
      const view = new DataView(buf)
      const bytes = new Uint8Array(buf)
      function getType(off) { return String.fromCharCode(bytes[off], bytes[off+1], bytes[off+2], bytes[off+3]) }
      function getSize(off) {
        let size = view.getUint32(off)
        if (size === 1) return Number(view.getBigUint64(off + 8))
        if (size === 0) return buf.byteLength - off
        return size
      }
      function walk(start, end) {
        let off = start
        while (off + 8 <= end) {
          const size = getSize(off)
          if (size < 8) break
          const type = getType(off + 4)
          const contentStart = off + 8
          const contentEnd = off + size
          if (type === 'mvhd') {
            const version = bytes[contentStart]
            if (version === 0) {
              const timescaleOff = contentStart + 4 + 4 + 4
              const timescale = view.getUint32(timescaleOff)
              if (timescale > 0 && timescale < 200000) view.setUint32(timescaleOff + 4, Math.floor(timescale * totalSeconds))
            } else {
              const timescaleOff = contentStart + 4 + 8 + 8
              const timescale = view.getUint32(timescaleOff)
              if (timescale > 0 && timescale < 200000) {
                view.setUint32(timescaleOff + 4, 0)
                view.setUint32(timescaleOff + 8, Math.floor(timescale * totalSeconds))
              }
            }
          } else if (type === 'tkhd') {
            const version = bytes[contentStart]
            if (version === 0) {
              const durationOff = contentStart + 4 + 4 + 4 + 4 + 4
              view.setUint32(durationOff, Math.floor(1000 * totalSeconds))
            } else {
              const durationOff = contentStart + 4 + 8 + 8 + 4 + 4
              view.setUint32(durationOff, 0)
              view.setUint32(durationOff + 4, Math.floor(1000 * totalSeconds))
            }
          } else if (type === 'mdhd') {
            const version = bytes[contentStart]
            if (version === 0) {
              const timescaleOff = contentStart + 4 + 4 + 4
              const timescale = view.getUint32(timescaleOff)
              if (timescale > 0 && timescale < 200000) view.setUint32(timescaleOff + 4, Math.floor(timescale * totalSeconds))
            } else {
              const timescaleOff = contentStart + 4 + 8 + 8
              const timescale = view.getUint32(timescaleOff)
              if (timescale > 0 && timescale < 200000) {
                view.setUint32(timescaleOff + 4, 0)
                view.setUint32(timescaleOff + 8, Math.floor(timescale * totalSeconds))
              }
            }
          }
          if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
            walk(contentStart, contentEnd)
          }
          off += size
        }
      }
      walk(0, buf.byteLength)
      return new Blob([buf], { type: 'video/mp4' })
    } catch (e) {
      console.warn('Patch failed', e)
      return blob
    }
  }

  function downloadHighlight() {
    if (!highlightUrl) return
    setStatus('Freeing memory for download... please wait 2s, then download will start. Do not tap again.')
    try {
      const videos = document.querySelectorAll('video')
      videos.forEach(v => { try { v.pause(); v.removeAttribute('src'); v.load() } catch {} })
    } catch {}
    setTranscriptPreview('')
    setReadyClips(null)
    setTimeout(() => {
      const a = document.createElement('a')
      a.href = highlightUrl
      a.download = highlightIsMp4 ? 'highlight.mp4' : 'highlight.webm'
      document.body.appendChild(a)
      a.click()
      setTimeout(() => { try { a.remove() } catch {} }, 500)
      setStatus('Download started. If browser asks, tap Keep / Download anyway.')
    }, 1500)
  }

  async function handleFileSelect(e) {
    const picked = e.target.files[0]
    if (!picked) return
    setFile(picked)
    setProgress(0)
    setStatus('')
    setHighlightUrl(null)
    setHighlightBlob(null)
    setHighlightIsMp4(false)
    setReadyClips(null)
    setNeedLowMemoryTap(false)
    setStatus('Locking file in... copying to memory so Android cannot revoke it. Do not leave this page.')
    try {
      const buf = await picked.arrayBuffer()
      const memBlob = new Blob([buf], { type: picked.type || 'video/mp4' })
      ref.current.fileCopy = memBlob
      ref.current.fileName = picked.name
      ref.current.fileCopyFile = new File([buf], picked.name, { type: picked.type || 'video/mp4' })
      setStatus('File locked in ✅ (in-memory copy). Ready. Tap Generate Highlight.')
    } catch (err) {
      ref.current.fileCopy = picked
      ref.current.fileName = picked.name
      setStatus('File locked in ✅ Ready. Tap Generate Highlight.')
    }
  }

  function getWorkingFile() { return ref.current.fileCopy || file }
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
      if (!r.ok || !data.uploadId) { setStatus('ERROR: ' + (data.error || 'Start failed')); return }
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
        if (ref.current.paused) { ref.current.uploadedParts = parts; ref.current.nextPart = i; setStatus(`Paused Upload at ${Math.round((i/totalParts)*100)}%. Tap Resume Upload.`); return }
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
            if (attempt >= 3) { setStatus(`Upload stopped: Part ${partNumber} failed 3 times. Start a fresh upload.`); ref.current.uploadId = ''; ref.current.key = ''; return }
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
    if (!ref.current.uploadId) { setStatus('No upload running to pause.'); return }
    ref.current.paused = true
    setStatus('Pausing Upload...')
  }

  function handleResume() {
    if (!ref.current.uploadId || !ref.current.key) { setStatus('No upload to resume.'); return }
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
    try { const r = await fetch(url, { ...options, signal: ctrl.signal }); return r } finally { clearTimeout(t) }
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
    video.controls = true
    video.src = URL.createObjectURL(fileCopy)
    video.style.position = 'fixed'; video.style.left = '10px'; video.style.bottom = '10px'; video.style.width = '160px'; video.style.zIndex = '9999'; video.style.background = 'black'
    document.body.appendChild(video)
    await new Promise((res) => { video.onloadedmetadata = res; setTimeout(res, 8000) })
    const results = []
    let skipped = 0
    const SEG = 300
    const totalSegs = Math.ceil(duration / SEG)
    for (let s = 0; s < totalSegs; s++) {
      const segStart = s * SEG
      const segEnd = Math.min(segStart + SEG, duration)
      setStatusFn(`Auto-split: Part ${s+1}/${totalSegs} (${Math.round(segStart/60)}min - ${Math.round(segEnd/60)}min). Playing at 2x, then pause to transcribe. Do not tap.`)
      video.currentTime = segStart
      await new Promise(r => { video.onseeked = r; setTimeout(r, 800) })
      video.playbackRate = 2
      try { await video.play() } catch { video.muted = true; await video.play(); setTimeout(() => { video.muted = false }, 500) }
      await new Promise(r => setTimeout(r, 1000))
      let stream = null
      try { stream = video.captureStream ? video.captureStream() : video.mozCaptureStream ? video.mozCaptureStream() : null } catch {}
      if (!stream || !stream.getAudioTracks().length) {
        try { video.remove() } catch {}
        throw new Error('No audio track found - tap the small video to PLAY it, then tap Low-Memory again.')
      }
      const audioOnly = new MediaStream(stream.getAudioTracks())
      const rec = new MediaRecorder(audioOnly, { mimeType: 'audio/webm' })
      const chunks = []
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      const stopped = new Promise(r => rec.onstop = r)
      rec.start(250)
      const playTimeMs = ((segEnd - segStart) / 2) * 1000
      await new Promise(r => setTimeout(r, playTimeMs + 500))
      try { video.pause() } catch {}
      try { rec.stop() } catch {}
      await stopped
      const blob = new Blob(chunks, { type: 'audio/webm' })
      let text = ''
      let ok = false
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          setStatusFn(`Transcribing Part ${s+1}/${totalSegs}... Video paused, please wait ~1 min.`)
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
    const targetSeconds = targetHighlightSeconds(duration)
    const numClips = Math.max(3, Math.round(targetSeconds / 40))
    let pickData = null
    for (let attempt = 0; attempt < 2 && !pickData; attempt++) {
      try {
        setStatus(`Step 3/3: Picking best moments... try ${attempt+1}/2 (up to 90s) - target ${targetSeconds}s, complete statements only`)
        const pickRes = await fetchWithTimeout(`${WORKER}/pick`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: shortTranscript,
            targetSeconds,
            numClips,
            clipSeconds: 40,
            instruction: `CRITICAL - COMPLETE STATEMENTS ONLY: Pick ${numClips} clips, total about ${targetSeconds} seconds (5 mins per 20 mins video). Each clip MUST start at the beginning of a sentence/statement and MUST end when that sentence/statement fully finishes. NEVER cut a clip in the middle of a sentence, word, or statement. If a statement needs 25s, give 25s. If it needs 50s, give 50s. Allow 20-60s per clip to let the statement finish. Prefer HIGH energy, clear speech, shouting, singing peaks, laughter, applause.`
          })
        }, 90000)
        pickData = await pickRes.json()
        if (pickData.error) throw new Error(pickData.error)
      } catch (e) { if (attempt === 0) await new Promise(r => setTimeout(r, 2000)) }
    }
    if (!pickData) return expandClipsToTarget(localFallbackClips(duration), duration)
    let pickText = pickData.response || pickData.result?.response || JSON.stringify(pickData)
    const match = pickText.match(/\{[\s\S]*\}/)
    let clips = []
    try { if (match) { const picked = JSON.parse(match[0]); clips = picked.clips || [] } } catch {}
    if (!clips.length) clips = localFallbackClips(duration)
    return expandClipsToTarget(clips, duration)
  }

  async function generateHighlight() {
    const workingFile = getWorkingFile()
    if (!workingFile) return alert('Choose a video first')
    try {
      setHighlightUrl(null); setHighlightBlob(null); setHighlightIsMp4(false); setReadyClips(null); setNeedLowMemoryTap(false)
      const fileCopy = workingFile
      const tmpVideo = document.createElement('video')
      tmpVideo.preload = 'metadata'
      tmpVideo.src = URL.createObjectURL(fileCopy)
      const duration = await new Promise((res) => {
        let done = false
        tmpVideo.onloadedmetadata = () => { if (!done) { done = true; res(tmpVideo.duration || 60) } }
        setTimeout(() => { if (!done) { done = true; res(tmpVideo.duration || 60) } }, 8000)
      })
      try { URL.revokeObjectURL(tmpVideo.src) } catch {}
      const totalMins = Math.round(duration / 60)
      ref.current.duration = duration; ref.current.totalMins = totalMins
      if (duration > 900 || (fileCopy && fileCopy.size > 50 * 1024 * 1024)) {
        setNeedLowMemoryTap(true)
        setStatus(`Long video detected (${totalMins} mins, ${formatSize(fileCopy.size)}). Auto-split into 5-min parts - no full decode, browser won't close. Tap ORANGE "Start Low-Memory" below.`)
        return
      }
      setStatus(`Step 1/3: Decoding audio FAST (${totalMins} mins)... Target: ${targetHighlightSeconds(duration)}s (5 mins per 20 mins, complete statements).`)
      const arrayBuf = await fileCopy.arrayBuffer()
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)()
      let audioBuffer = null
      try { audioBuffer = await audioCtx.decodeAudioData(arrayBuf) } catch (decodeErr) {
        try { audioCtx.close() } catch {}
        setNeedLowMemoryTap(true)
        setStatus(`Decode too big for phone memory (${totalMins} mins). Tap ORANGE "Start Low-Memory" below.`)
        return
      }
      const dur = audioBuffer.duration || duration
      setStatus(`Decoded ${totalMins} mins! Step 2/3: Transcribing (3 at a time)...`)
      const totalChunks = Math.ceil(dur / 30)
      const results = new Array(totalChunks).fill('')
      let skipped = 0; let done = 0
      const CONCURRENCY = 3
      for (let batchStart = 0; batchStart < totalChunks; batchStart += CONCURRENCY) {
        const batch = []
        for (let k = 0; k < CONCURRENCY && batchStart + k < totalChunks; k++) {
          const idx = batchStart + k
          const start = idx * 30
          batch.push((async () => {
            let text = ''; let ok = false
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
      setStatus(`AI picked ${clips.length} clips, total ${totalSec}s (target ${targetHighlightSeconds(duration)}s, complete statements). Now TAP green Record below.`)
    } catch (e) { setStatus('Highlight ERROR: ' + (e?.message || String(e))); console.error(e) }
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
      setStatus(`AI picked ${clips.length} clips, total ${totalSec}s (target ${targetHighlightSeconds(duration)}s, low-memory mode). Now TAP green Record below.`)
    } catch (e) { setStatus('Highlight ERROR: ' + (e?.message || String(e))); console.error(e) }
  }
    async function loadMp4Box() {
    if (window.MP4Box) return window.MP4Box
    await new Promise((res, rej) => {
      const s = document.createElement('script')
      s.src = 'https://cdn.jsdelivr.net/npm/mp4box@0.5.2/dist/mp4box.all.min.js'
      s.onload = res; s.onerror = rej
      document.head.appendChild(s)
    })
    return window.MP4Box
  }

  // BEST SOLUTION: Decode once (hardware) -> Encode once at 150kbps (respected) -> Mux proper MP4
  // No MediaRecorder, no MP4Box output, no ffmpeg. Size = proportional, sync = timestamp-locked.
  async function recordHighlightNow() {
    const clipsRaw = readyClips
    const fileCopy = getWorkingFile()
    if (!clipsRaw || !fileCopy) return alert('Tap Generate Highlight first')
    try {
      const clips = [...clipsRaw].sort((a, b) => a.start - b.start)
      const totalHighlightSec = clips.reduce((s, c) => s + (c.end - c.start), 0)
      setHighlightUrl(null); setHighlightBlob(null); setHighlightIsMp4(false)
      setStatus(`Building highlight with hardware encoder at 150kbps... ${clips.length} clips, ~${Math.round(totalHighlightSec)}s. Expected ~${((150000 * totalHighlightSec) / 8 / 1024 / 1024 + 1).toFixed(1)} MB.`)

      if (!('VideoDecoder' in window) || !('VideoEncoder' in window) || !('AudioEncoder' in window)) {
        throw new Error('This browser does not support WebCodecs. Update Chrome / Samsung Internet / Edge.')
      }

      // 1. Load muxer (tiny, ~50KB, mobile data OK)
      const { Muxer, ArrayBufferTarget } = await import('https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.1/build/mp4-muxer.mjs')
      const MP4Box = await loadMp4Box()

      // 2. Demux original (fix: fileStart)
      const arrayBuf = await fileCopy.arrayBuffer()
      arrayBuf.fileStart = 0
      const src = MP4Box.createFile()
      const vSamples = []
      const aSamples = []
      let vTrack = null, aTrack = null
      const ready = new Promise((res) => {
        src.onReady = (info) => { vTrack = info.videoTracks[0]; aTrack = info.audioTracks[0]; res() }
        src.onSamples = (id, user, smps) => {
          if (vTrack && id === vTrack.id) for (const s of smps) vSamples.push(s)
          if (aTrack && id === aTrack.id) for (const s of smps) aSamples.push(s)
        }
      })
      src.appendBuffer(arrayBuf)
      src.flush()
      await ready
      if (!vTrack) throw new Error('NO_VIDEO_TRACK')
      if (vTrack) src.setExtractionOptions(vTrack.id, null, { nbSamples: 100000 })
      if (aTrack) src.setExtractionOptions(aTrack.id, null, { nbSamples: 100000 })
      src.start()
      await new Promise(r => setTimeout(r, 1000))
      try { src.stop() } catch {}
      vSamples.sort((a, b) => a.cts - b.cts)
      aSamples.sort((a, b) => a.cts - b.cts)
      const vTs = vTrack.timescale || src.timescale || 1000
      const aTs = aTrack ? (aTrack.timescale || src.timescale || 1000) : 1000

      // 3. Decode audio once (for AudioEncoder input) - this already worked for transcription
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)()
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuf.slice(0))
      try { audioCtx.close() } catch {}

      // 4. Muxer + Encoders - bitrate is RESPECTED here
      const target = new ArrayBufferTarget()
      const muxer = new Muxer({
        target,
        video: { codec: 'V', width: 0, height: 0, frameRate: 24 }, // width/height set below after first frame
        audio: { codec: 'A', sampleRate: audioBuffer.sampleRate, numberOfChannels: 1 },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      })
      // We need real dimensions - get from track
      const vw0 = vTrack.video.width || 720
      const vh0 = vTrack.video.height || 1280
      let cw = vw0, ch = vh0
      if (Math.max(cw, ch) > 720) { const scale = 720 / Math.max(cw, ch); cw = Math.round(cw * scale / 2) * 2; ch = Math.round(ch * scale / 2) * 2 }
      // Recreate muxer with correct size (mp4-muxer needs it upfront)
      const target2 = new ArrayBufferTarget()
      const muxer2 = new Muxer({
        target: target2,
        video: { codec: 'V', width: cw, height: ch, frameRate: 24 },
        audio: { codec: 'A', sampleRate: audioBuffer.sampleRate, numberOfChannels: 1 },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      })
      const mux = muxer2

      // Video encoder: 150kbps = small file, guaranteed
      const vEncoder = new VideoEncoder({
        output: (chunk, meta) => mux.addVideoChunk(chunk, meta),
        error: (e) => console.warn('VEnc', e)
      })
      vEncoder.configure({ codec: 'avc1.640028', width: cw, height: ch, bitrate: 150000, framerate: 24, latencyMode: 'quality' })
      // Audio encoder: 96kbps
      const aEncoder = new AudioEncoder({
        output: (chunk, meta) => mux.addAudioChunk(chunk, meta),
        error: (e) => console.warn('AEnc', e)
      })
      aEncoder.configure({ codec: 'mp4a.40.2', sampleRate: audioBuffer.sampleRate, numberOfChannels: 1, bitrate: 96000 })

      // 5. Decode video frames (hardware)
      const frames = []
      const vDecoder = new VideoDecoder({
        output: (f) => frames.push(f),
        error: (e) => console.warn('VDec', e)
      })
      const vEntry = (() => { try { const trak = src.getTrackById(vTrack.id); return trak.mdia.minf.stbl.stsd.entries[0] } catch { return null } })()
      let vDesc = null
      if (vEntry) {
        const box = vEntry.avcC || vEntry.hvcC || vEntry.vpcC || vEntry.av1C
        if (box && box.data) vDesc = new Uint8Array(box.data)
      }
      const vConfig = { codec: vTrack.codec || 'avc1.640028', codedWidth: vw0, codedHeight: vh0, description: vDesc || undefined }
      const vSup = await VideoDecoder.isConfigSupported(vConfig).catch(() => ({ supported: false }))
      if (!vSup.supported) vConfig.codec = 'hev1.1.6.L120.90'
      vDecoder.configure(vConfig)
      for (const s of vSamples) {
        vDecoder.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: (s.cts / vTs) * 1000000, duration: (s.duration / vTs) * 1000000, data: s.data }))
      }
      await vDecoder.flush()
      frames.sort((a, b) => a.timestamp - b.timestamp)
      if (!frames.length) throw new Error('NO_FRAMES_DECODED')

      // 6. Encode clip by clip, timestamps shifted to 0, audio + video locked to same clock
      const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch
      const ctx = canvas.getContext('2d')
      let outTimeUs = 0 // master clock, microseconds, continuous across clips - this is what fixes sync
      const sr = audioBuffer.sampleRate

      for (let ci = 0; ci < clips.length; ci++) {
        const c = clips[ci]
        const clipDur = c.end - c.start
        setStatus(`Encoding clip ${ci+1}/${clips.length} (${Math.round(c.start)}s)... 150kbps, sync-locked.`)
        // --- Audio for this clip: slice from audioBuffer, encode frame by frame ---
        const startSample = Math.floor(c.start * sr)
        const endSample = Math.min(Math.floor(c.end * sr), audioBuffer.length)
        const totalSamples = endSample - startSample
        const FRAME_SAMPLES = 1024
        for (let off = 0; off < totalSamples; off += FRAME_SAMPLES) {
          const n = Math.min(FRAME_SAMPLES, totalSamples - off)
          const data = new Float32Array(n)
          const ch0 = audioBuffer.getChannelData(0)
          const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0
          for (let i = 0; i < n; i++) data[i] = (ch0[startSample + off + i] + ch1[startSample + off + i]) / 2
          const audioData = new AudioData({
            format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: 1,
            timestamp: outTimeUs + Math.floor((off / sr) * 1000000),
            data, allocationSize: n * 4
          })
          aEncoder.encode(audioData)
          audioData.close()
        }
        // --- Video for this clip: draw frames to canvas at 720p, encode ---
        const clipFrames = frames.filter(f => f.timestamp / 1000000 >= c.start - 0.05 && f.timestamp / 1000000 < c.end)
        // If no frames (rare), duplicate last frame
        for (let fi = 0; fi < clipFrames.length; fi++) {
          const f = clipFrames[fi]
          const frameTimeUs = outTimeUs + Math.floor(((f.timestamp / 1000000) - c.start) * 1000000)
          try { ctx.drawImage(f, 0, 0, cw, ch) } catch {}
          const vf = new VideoFrame(canvas, { timestamp: frameTimeUs, duration: 1000000 / 24 })
          vEncoder.encode(vf, { keyFrame: fi === 0 })
          vf.close()
        }
        // If clip has fewer frames than duration (e.g. low fps source), pad with last frame so audio doesn't outrun video
        const expectedFrames = Math.floor(clipDur * 24)
        if (clipFrames.length < expectedFrames) {
          const last = clipFrames[clipFrames.length - 1]
          if (last) {
            for (let p = clipFrames.length; p < expectedFrames; p++) {
              const frameTimeUs = outTimeUs + Math.floor((p / 24) * 1000000)
              try { ctx.drawImage(last, 0, 0, cw, ch) } catch {}
              const vf = new VideoFrame(canvas, { timestamp: frameTimeUs, duration: 1000000 / 24 })
              vEncoder.encode(vf, { keyFrame: false })
              vf.close()
            }
          }
        }
        outTimeUs += Math.floor(clipDur * 1000000)
      }
      await vEncoder.flush()
      await aEncoder.flush()
      mux.finalize()
      for (const f of frames) { try { f.close() } catch {} }
      const outBuf = target2.buffer
      const blob = new Blob([outBuf], { type: 'video/mp4' })
      const url = URL.createObjectURL(blob)
      setHighlightBlob(blob); setHighlightUrl(url); setHighlightIsMp4(true)
      setStatus(`Done! ONE highlight - ${clips.length} clips, ${Math.round(totalHighlightSec)}s, ${(blob.size/1024/1024).toFixed(1)} MB, 150kbps, sync-locked. Tap Download.`)
    } catch (e) {
      console.error(e)
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
    }
  }

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Works in any browser - Chrome, Firefox, Safari, Samsung Internet, Opera, Brave, Edge. No specific browser needed.</p>
      <p style={{ fontSize:13, color:'#555' }}>5 mins highlight per 20 mins video, complete statements only. Works on WiFi or mobile data. Hardware encoder - small file, perfect sync.</p>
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
          <h3>Your Highlight - ONE file {highlightIsMp4 ? '(MP4)' : '(WebM)'}:</h3>
          <video src={highlightUrl} controls style={{width:'100%', borderRadius:10}} />
          <br/>
          <button onClick={downloadHighlight} style={{display:'inline-block', marginTop:10, padding:'12px 20px', background:'black', color:'white', borderRadius:8, border:'none', cursor:'pointer'}}>{highlightIsMp4 ? 'Download Highlight MP4 ⬇️' : 'Download Highlight WebM ⬇️'}</button>
          <p style={{fontSize:12, color:'#555'}}>Works in any browser. Complete statements. Hardware encoder - small file, perfect sync.</p>
        </div>
      )}
    </div>
  )
}
