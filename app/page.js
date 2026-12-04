'use client'
import { useState, useRef } from 'react'

export default function Home() {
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
      const key = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.-]/g,'_')
      setStatus('Starting upload...')
      setProgress(0)
      const r = await fetch('/api/r2', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ action:'start', key }) })
      const data = await r.json()
      if (!r.ok || !data.uploadId) {
        setStatus('ERROR: ' + (data.error || 'Start failed - check R2 env vars in Vercel'))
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
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            setStatus(`Uploading part ${partNumber}/${totalParts} (try ${attempt}) - ${Math.round((i/totalParts)*100)}%`)

            // --- SIGN STEP (Vercel) ---
            let sData
            try {
              const s = await fetch('/api/r2', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ action:'sign', key, uploadId, partNumber }) })
              sData = await s.json()
              if (!s.ok || !sData.url) throw new Error('SIGN-API: ' + (sData.error || s.status))
            } catch(e) { throw new Error('SIGN FAILED: ' + e.message) }

            // --- PUT STEP (Browser -> R2) ---
            try {
              const res = await fetch(sData.url, { method:'PUT', body: chunk })
              if (!res.ok) throw new Error('PUT status ' + res.status)
              etag = res.headers.get('ETag')?.replace(/"/g,'')
            } catch(e) { throw new Error('PUT-TO-R2 FAILED: ' + e.message) }

            break
          } catch (err) {
            if (attempt === 3) throw err
            await new Promise(r => setTimeout(r, 2000 * attempt))
          }
        }
        parts.push({ ETag: etag, PartNumber: partNumber })
        ref.current.uploadedParts = parts
        ref.current.nextPart = i + 1

        const pct = Math.round(((i+1)/totalParts)*100)
        setProgress(pct)
        setStatus(`Uploading: ${formatSize(end)} / ${formatSize(file.size)} - ${pct}%`)
      }

      const c = await fetch('/api/r2', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ action:'complete', key, uploadId, parts }) })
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
      <p style={{ fontSize:13, color:'#555' }}>R2 - No 100MB limit. 5MB chunks. Pause / Resume works.</p>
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
