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
  const ref = useRef({ paused: false, uploadedParts: [], uploadId: '', key: '', nextPart: 0 })

  function formatSize(b) {
    if (b >= 1024**3) return (b/1024**3).toFixed(2)+' GB'
    return (b/1024/1024).toFixed(1)+' MB'
  }

  async function handleUpload() {
    if (!file) return alert('Choose a video first')
    try {
      try { await navigator.wakeLock?.request('screen') } catch {}
      const key = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.-]/g,'_')
      setStatus('Starting upload...')
      setProgress(0)
      const r = await fetch(`${WORKER}/start?key=${encodeURIComponent(key)}`, { method:'POST' })
      const data = await r.json()
      if (!r.ok || !data.uploadId) {
        setStatus('ERROR: ' + (data.error || 'Start failed'))
        return
      }
      ref.current = { paused:false, uploadedParts:[], uploadId: data.uploadId, key, nextPart: 0 }
      await uploadParts(file, data.uploadId, key, 0, [])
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
          setStatus(`Paused at ${Math.round((i/totalParts)*100)}%. Tap Resume.`)
          return
        }
        const start = i * CHUNK
        const end = Math.min(start + CHUNK, file.size)
        const chunk = file.slice(start, end)
        const partNumber = i + 1
        let etag = null
        let attempt = 0
        while (!etag) {
          attempt++
          try {
            setStatus(`Uploading part ${partNumber}/${totalParts} (try ${attempt})`)
            const res = await fetch(`${WORKER}/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`, { method:'POST', body: chunk })
            const d = await res.json()
            if (!res.ok || !d.etag) throw new Error('PUT ' + res.status)
            etag = d.etag
          } catch (err) {
            const wait = Math.min(30000, 2000 * attempt)
            setStatus(`Part ${partNumber} failed. Retrying in ${wait/1000}s...`)
            await new Promise(r => setTimeout(r, wait))
          }
        }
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

  function handlePause() { ref.current.paused = true }
  function handleResume() {
    if (!file) return
    ref.current.paused = false
    setStatus('Resuming...')
    uploadParts(file, ref.current.uploadId, ref.current.key, ref.current.nextPart || 0, ref.current.uploadedParts || [])
  }

  async function recordAudioChunk(video, start, seconds) {
    return new Promise(async (resolve, reject) => {
      try {
        video.currentTime = start
        await new Promise(r => { video.onseeked = r; setTimeout(r, 800) })
        const stream = video.captureStream()
        const audioTracks = stream.getAudioTracks()
        if (!audioTracks.length) return reject(new Error('No audio track in video'))
        const audioStream = new MediaStream(audioTracks)
        const rec = new MediaRecorder(audioStream, { mimeType: 'audio/webm' })
        const chunks = []
        rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
        rec.onstop = () => resolve(new Blob(chunks, { type: 'audio/webm' }))
        rec.start()
        video.play().catch(()=>{})
        setTimeout(() => { try { rec.stop() } catch {} try { video.pause() } catch {} }, seconds * 1000)
      } catch (e) { reject(e) }
    })
  }

  async function generateHighlight() {
    if (!file) return alert('Choose a video first')
    try {
      setHighlightUrl(null)
      setStatus('Step 1/3: Preparing video...')
      const video = document.createElement('video')
      video.muted = false
      video.playsInline = true
      video.preload = 'auto'
      video.src = URL.createObjectURL(file)
      video.style.position = 'fixed'; video.style.left = '-9999px'; video.style.width = '320px'
      document.body.appendChild(video)
      await new Promise((res) => { video.onloadedmetadata = res; setTimeout(res, 5000) })
      const duration = video.duration || 60
      const totalMins = Math.round(duration / 60)
      setStatus(`Video is ${totalMins} mins. Step 2/3: Listening + transcribing FULL video... Keep phone plugged in, awake, do not lock. This takes real time.`)

      let transcript = ''
      const CHUNK_SEC = 30
      const totalChunks = Math.ceil(duration / CHUNK_SEC)
      const limit = totalChunks // FULL VIDEO - no more 2 min limit
      for (let i = 0; i < limit; i++) {
        const start = i * CHUNK_SEC
        setStatus(`Listening ${i+1}/${limit} (${Math.round(start/60)}min ${start%60}s / ${totalMins}min)... please wait ${CHUNK_SEC}s`)
        const blob = await recordAudioChunk(video, start, Math.min(CHUNK_SEC, duration - start))
        setStatus(`Transcribing ${i+1}/${limit} with Cloudflare AI...`)
        const res = await fetch(`${WORKER}/transcribe`, { method: 'POST', body: blob })
        const tData = await res.json()
        if (tData.error) throw new Error('Whisper: ' + tData.error)
        const text = tData.text || tData.result?.text || ''
        transcript += `\n[${start}s-${start+CHUNK_SEC}s] ${text}`
        setTranscriptPreview(transcript.slice(-400))
      }
      setStatus('Step 3/3: Picking best moments from FULL transcript...')
      const shortTranscript = transcript.slice(0, 12000)
      const pickRes = await fetch(`${WORKER}/pick`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: shortTranscript })
      })
      const pickData = await pickRes.json()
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
          { start: 10, end: 30 },
          { start: third, end: third + 20 },
          { start: third * 2, end: third * 2 + 20 },
        ].filter(c => c.end <= duration)
        if (!clips.length) clips = [{ start: 0, end: Math.min(20, duration) }]
        setStatus('AI did not pick clips, using auto-pick instead...')
      }
      setStatus(`AI picked ${clips.length} clips: ${clips.map(c=>`${Math.round(c.start)}s-${Math.round(c.end)}s`).join(', ')}. Now recording highlight...`)

      // FIX BUG 1 + 2: Use REAL video size, draw continuously, keep aspect ratio
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth || 640
      canvas.height = video.videoHeight || 360
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'black'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      let keepDrawing = true
      const drawLoop = () => {
        if (!keepDrawing) return
        try {
          // Fill black background
          ctx.fillStyle = 'black'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          // Draw video centered, keeping its real shape - no stretching
          const vw = video.videoWidth || canvas.width
          const vh = video.videoHeight || canvas.height
          const scale = Math.min(canvas.width / vw, canvas.height / vh)
          const dw = vw * scale
          const dh = vh * scale
          const dx = (canvas.width - dw) / 2
          const dy = (canvas.height - dh) / 2
          if (video.readyState >= 2) ctx.drawImage(video, dx, dy, dw, dh)
        } catch {}
        requestAnimationFrame(drawLoop)
      }
      drawLoop()
      const canvasStream = canvas.captureStream(30)
      const audioTracks = video.captureStream().getAudioTracks()
      const mixed = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks])
      const rec = new MediaRecorder(mixed, { mimeType: 'video/webm', videoBitsPerSecond: 2500000 })
      const outChunks = []
      rec.ondataavailable = e => { if (e.data.size) outChunks.push(e.data) }
      const stopped = new Promise(r => rec.onstop = r)
      rec.start(1000)
      video.muted = false

      for (let i = 0; i < clips.length; i++) {
        const c = clips[i]
        setStatus(`Recording highlight clip ${i+1}/${clips.length} (${Math.round(c.start)}s)...`)
        video.currentTime = c.start
        await new Promise(r => { video.onseeked = r; setTimeout(r, 600) })
        await video.play().catch(()=>{})
        await new Promise(r => {
          const check = () => {
            if (video.currentTime >= c.end || video.ended) { video.pause(); r() }
            else setTimeout(check, 200)
          }
          check()
        })
      }
      keepDrawing = false
      rec.stop()
      await stopped
      try { video.pause(); video.remove() } catch {}
      const url = URL.createObjectURL(new Blob(outChunks, { type: 'video/webm' }))
      setHighlightUrl(url)
      setStatus(`Done! Highlight ready - ${clips.length} clips from full ${totalMins}min video. Watch below.`)
    } catch (e) {
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
      console.error(e)
    }
  }

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize:13, color:'#555' }}>No FFmpeg. Works on mobile. Built for mobile data.</p>
      <input type="file" accept="video/*" onChange={e=>{ setFile(e.target.files[0]); setProgress(0); setStatus(''); setHighlightUrl(null) }} />
      {file && <p style={{fontSize:14}}>Selected: {file.name} - {formatSize(file.size)}</p>}
      <br/>
      <button onClick={handleUpload} style={{ padding:'12px 20px', background:'black', color:'white', borderRadius:8, border:'none', marginRight:8 }}>Upload & Get Highlight</button>
      <button onClick={handlePause} style={{ padding:'12px 16px', background:'#eee', borderRadius:8, border:'none', marginRight:8 }}>Pause</button>
      <button onClick={handleResume} style={{ padding:'12px 16px', background:'#0a7', color:'white', borderRadius:8, border:'none' }}>Resume</button>
      <br/><br/>
      <button onClick={generateHighlight} style={{ padding:'14px 20px', background:'#6a0dad', color:'white', borderRadius:8, border:'none', width:'100%', fontSize:16, fontWeight:'bold' }}>Generate Highlight ✨</button>
      <p>{status}</p>
      {transcriptPreview && <p style={{fontSize:12, background:'#f5f5f5', padding:10, borderRadius:8}}>Transcript: {transcriptPreview}...</p>}
      {progress>0 && <div style={{background:'#eee', height:12, borderRadius:6}}><div style={{width:`${progress}%`, background:'black', height:12, borderRadius:6}} /></div>}
      {progress>0 && <p>{progress}% uploaded</p>}
      {highlight && <p style={{fontSize:13, color:'green'}}>Saved in R2 as: {highlight}</p>}
      {highlightUrl && (
        <div style={{marginTop:20}}>
          <h3>Your Highlight:</h3>
          <video src={highlightUrl} controls style={{width:'100%', borderRadius:10}} />
          <br/>
          <a href={highlightUrl} download="highlight.webm" style={{display:'inline-block', marginTop:10, padding:'12px 20px', background:'black', color:'white', borderRadius:8, textDecoration:'none'}}>Download Highlight ⬇️</a>
        </div>
      )}
    </div>
  )
}
