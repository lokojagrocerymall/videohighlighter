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
        setStatus('ERROR: ' + (data.error || 'Start failed - check R2 binding in Worker'))
        return
      }
      ref.current = { paused:false, uploadedParts:[], uploadId: data.uploadId, key, nextPart: 0 }
      await uploadParts(file, data.uploadId, key, 0, [])
    } catch (e) {
      setStatus('ERROR: ' + e.message)
    }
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
          setStatus(`Paused at ${Math.round((i/totalParts)*100)}%. Tap Resume - no data lost.`)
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
            const t0 = Date.now()
            setStatus(`Uploading part ${partNumber}/${totalParts} (try ${attempt}) - ${Math.round((i/totalParts)*100)}%`)
            const res = await fetch(`${WORKER}/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`, { method:'POST', body: chunk })
            const d = await res.json()
            if (!res.ok || !d.etag) throw new Error('PUT status ' + res.status + ' ' + (d.error || ''))
            etag = d.etag
            const secs = Math.max(1, (Date.now()-t0)/1000)
            const speed = (chunk.size/1024/secs).toFixed(1)
            setStatus(`Part ${partNumber} done at ${speed} KB/s`)
          } catch (err) {
            const wait = Math.min(30000, 2000 * attempt)
            setStatus(`Part ${partNumber} failed (${err.message}). Retrying in ${wait/1000}s - will keep trying, don't close.`)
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
      if (!c.ok) {
        setStatus('ERROR completing: ' + (cData.error || 'Failed'))
        return
      }
      setStatus('Done! Uploaded to R2. Your highlight is ready.')
      setProgress(100)
      setHighlight(key)
    } catch (e) {
      setStatus('ERROR: ' + e.message + ' - Tap Resume to continue.')
    }
  }

  function handlePause() { ref.current.paused = true }
  function handleResume() {
    if (!file) return
    ref.current.paused = false
    setStatus('Resuming...')
    uploadParts(file, ref.current.uploadId, ref.current.key, ref.current.nextPart || 0, ref.current.uploadedParts || [])
  }

  // --- NEW: GENERATE HIGHLIGHT ---
  async function generateHighlight() {
    if (!file) return alert('Choose a video first')
    try {
      setHighlightUrl(null)
      setStatus('Step 1/4: Loading video editor...')
      const { FFmpeg } = await import('@ffmpeg/ffmpeg')
      const { fetchFile, toBlobURL } = await import('@ffmpeg/util')
      const ffmpeg = new FFmpeg()
      ffmpeg.on('log', ({ message }) => console.log(message))
      // FIXED: jsDelivr instead of unpkg
      const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm'
      await ffmpeg.load({
        coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm'),
      })

      await ffmpeg.writeFile('input.mp4', await fetchFile(file))

      const duration = await new Promise((resolve) => {
        const v = document.createElement('video')
        v.preload = 'metadata'
        v.onloadedmetadata = () => resolve(v.duration)
        v.onerror = () => resolve(120)
        v.src = URL.createObjectURL(file)
      })
      setStatus(`Video is ${Math.round(duration)}s. Step 2/4: Transcribing in 30s chunks...`)

      let transcript = ''
      const CHUNK_SEC = 30
      const totalChunks = Math.ceil(duration / CHUNK_SEC)
      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SEC
        const chunkName = `chunk${i}.mp3`
        const code = await ffmpeg.exec(['-ss', String(start), '-t', String(CHUNK_SEC), '-i', 'input.mp4', '-vn', '-ac', '1', '-ar', '16000', chunkName])
        if (code !== 0) throw new Error(`FFmpeg audio chunk ${i} failed code ${code}`)
        const data = await ffmpeg.readFile(chunkName)
        // FIXED: proper Blob from Uint8Array buffer
        const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        const blob = new Blob([buf], { type: 'audio/mp3' })
        setStatus(`Transcribing ${i+1}/${totalChunks} (${start}s)...`)
        const res = await fetch(`${WORKER}/transcribe`, { method: 'POST', body: blob })
        const tData = await res.json()
        if (tData.error) throw new Error('Whisper: ' + tData.error)
        const text = tData.text || tData.result?.text || ''
        transcript += `\n[${start}s-${start+CHUNK_SEC}s] ${text}`
        try { await ffmpeg.deleteFile(chunkName) } catch {}
        if (i >= 19) { transcript += '\n[NOTE: stopped at 10 mins for MVP test]'; break }
      }
      setTranscriptPreview(transcript.slice(0, 500))
      setStatus('Step 3/4: Picking best moments with AI...')

      const pickRes = await fetch(`${WORKER}/pick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript })
      })
      const pickData = await pickRes.json()
      let pickText = pickData.response || pickData.result?.response || JSON.stringify(pickData)
      const match = pickText.match(/\{[\s\S]*\}/)
      if (!match) throw new Error('AI did not return clips. Raw: ' + pickText.slice(0, 300))
      const picked = JSON.parse(match[0])
      const clips = picked.clips || []
      if (!clips.length) throw new Error('No clips picked')
      setStatus(`AI picked ${clips.length} clips. Step 4/4: Cutting video...`)

      let concatList = ''
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i]
        const out = `cut${i}.mp4`
        const code2 = await ffmpeg.exec(['-ss', String(c.start), '-to', String(c.end), '-i', 'input.mp4', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', out])
        if (code2 !== 0) throw new Error(`FFmpeg cut ${i} failed code ${code2}`)
        concatList += `file '${out}'\n`
        setStatus(`Cut ${i+1}/${clips.length} done`)
      }
      // FIXED: concat.txt must be Uint8Array, not string
      await ffmpeg.writeFile('concat.txt', new TextEncoder().encode(concatList))
      await ffmpeg.exec(['-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', 'highlight.mp4'])
      const outData = await ffmpeg.readFile('highlight.mp4')
      const outBuf = outData.buffer.slice(outData.byteOffset, outData.byteOffset + outData.byteLength)
      const url = URL.createObjectURL(new Blob([outBuf], { type: 'video/mp4' }))
      setHighlightUrl(url)
      setStatus(`Done! Highlight ready - ${clips.length} clips. Watch below and download.`)
    } catch (e) {
      // FIXED: show real error, not "undefined"
      setStatus('Highlight ERROR: ' + (e?.message || String(e)) + ' | ' + (e?.stack || '').slice(0, 200))
      console.error(e)
    }
  }

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize:13, color:'#555' }}>R2 - No 100MB limit. 5MB chunks via Cloudflare Worker. Pause / Resume works. Built for mobile data.</p>
      <input type="file" accept="video/*" onChange={e=>{ setFile(e.target.files[0]); setProgress(0); setStatus(''); setHighlightUrl(null) }} />
      {file && <p style={{fontSize:14}}>Selected: {file.name} - {formatSize(file.size)}</p>}
      <br/>
      <button onClick={handleUpload} style={{ padding:'12px 20px', background:'black', color:'white', borderRadius:8, border:'none', marginRight:8 }}>Upload & Get Highlight</button>
      <button onClick={handlePause} style={{ padding:'12px 16px', background:'#eee', borderRadius:8, border:'none', marginRight:8 }}>Pause</button>
      <button onClick={handleResume} style={{ padding:'12px 16px', background:'#0a7', color:'white', borderRadius:8, border:'none' }}>Resume</button>
      <br/><br/>
      <button onClick={generateHighlight} style={{ padding:'14px 20px', background:'#6a0dad', color:'white', borderRadius:8, border:'none', width:'100%', fontSize:16, fontWeight:'bold' }}>Generate Highlight ✨</button>
      <p>{status}</p>
      {transcriptPreview && <p style={{fontSize:12, background:'#f5f5f5', padding:10, borderRadius:8}}>Transcript preview: {transcriptPreview}...</p>}
      {progress>0 && <div style={{background:'#eee', height:12, borderRadius:6}}><div style={{width:`${progress}%`, background:'black', height:12, borderRadius:6}} /></div>}
      {progress>0 && <p>{progress}% uploaded</p>}
      {highlight && <p style={{fontSize:13, color:'green'}}>Saved in R2 as: {highlight}</p>}
      {highlightUrl && (
        <div style={{marginTop:20}}>
          <h3>Your Highlight:</h3>
          <video src={highlightUrl} controls style={{width:'100%', borderRadius:10}} />
          <br/>
          <a href={highlightUrl} download="highlight.mp4" style={{display:'inline-block', marginTop:10, padding:'12px 20px', background:'black', color:'white', borderRadius:8, textDecoration:'none'}}>Download Highlight ⬇️</a>
        </div>
      )}
    </div>
  )
}
