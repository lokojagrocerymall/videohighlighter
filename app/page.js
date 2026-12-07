'use client'
import { useState, useRef } from 'react'

export default function Home() {
  const WORKER = 'https://muddy-star-f97f.lokojagrocerymall.workers.dev'
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState(0)
  const [highlight, setHighlight] = useState(null)
  const ref = useRef({ paused: false, uploadedParts: [], uploadId: '', key: '', nextPart: 0 })

  function formatSize(b) {
    if (b >= 1024**3) return (b/1024**3).toFixed(2)+' GB'
    return (b/1024/1024).toFixed(1)+' MB'
  }

  async function handleUpload() {
    if (!file) return alert('Choose a video first')
    try {
      // Keep screen awake on mobile if possible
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
      const CHUNK = 1024*1024 // 1MB - fewer requests, better for mobile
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
        // Unlimited retries - never give up on mobile data
        while (!etag) {
          attempt++
          try {
            const t0 = Date.now()
            setStatus(`Uploading part ${partNumber}/${totalParts} (try ${attempt}) - ${Math.round((i/totalParts)*100)}%`)
            // NO AbortController timeout - slow parts are allowed to finish
            const res = await fetch(`${WORKER}/part?key=${encodeURIComponent(key)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`, { method:'POST', body: chunk, keepalive: true })
            const d = await res.json()
            if (!res.ok || !d.etag) throw new Error('PUT status ' + res.status + ' ' + (d.error || ''))
            etag = d.etag
            const secs = Math.max(1, (Date.now()-t0)/1000)
            const speed = (chunk.size/1024/secs).toFixed(1)
            setStatus(`Part ${partNumber} done at ${speed} KB/s`)
          } catch (err) {
            const wait = Math.min(30000, 2000 * attempt) // 2s, 4s, 6s... max 30s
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

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize:13, color:'#555' }}>R2 - No 100MB limit. 1MB chunks via Cloudflare Worker. Pause / Resume works. Built for mobile data.</p>
      <input type="file" accept="video/*" onChange={e=>{ setFile(e.target.files[0]); setProgress(0); setStatus('') }} />
      {file && <p style={{fontSize:14}}>Selected: {file.name} - {formatSize(file.size)}</p>}
      <br/>
      <button onClick={handleUpload} style={{ padding:'12px 20px', background:'black', color:'white', borderRadius:8, border:'none', marginRight:8 }}>Upload & Get Highlight</button>
      <button onClick={handlePause} style={{ padding:'12px 16px', background:'#eee', borderRadius:8, border:'none', marginRight:8 }}>Pause</button>
      <button onClick={handleResume} style={{ padding:'12px 16px', background:'#0a7', color:'white', borderRadius:8, border:'none' }}>Resume</button>
      <p>{status}</p>
      {progress>0 && <div style={{background:'#eee', height:12, borderRadius:6}}><div style={{width:`${progress}%`, background:'black', height:12, borderRadius:6}} /></div>}
      {progress>0 && <p>{progress}% uploaded</p>}
      {highlight && <p style={{fontSize:13, color:'green'}}>Saved in R2 as: {highlight}</p>}
    </div>
  )
}
