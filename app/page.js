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

  async function fetchWithProgress(url, label, onProg) {
    const res = await fetch(url)
    if (!res.ok) throw new Error('Download failed: ' + res.status)
    const total = Number(res.headers.get('content-length') || 0)
    const reader = res.body.getReader()
    const chunks = []
    let got = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      got += value.length
      if (total) onProg(label + ' ' + Math.round((got / total) * 100) + '%')
      else onProg(label + ' ' + formatSize(got) + ' downloaded...')
    }
    const all = new Uint8Array(got)
    let off = 0
    for (const c of chunks) { all.set(c, off); off += c.length }
    return all
  }

  // Fallback: record each clip ISOLATED - fresh video + fresh recorder per clip, seek BEFORE recording
  async function recordWithRecorder(fileCopy, clips, setStatus) {
    const allChunks = []
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i]
      const clipLen = c.end - c.start
      setStatus(`Fallback recording clip ${i+1}/${clips.length} (isolated, in sync)...`)
      const video = document.createElement('video')
      video.muted = false
      video.playsInline = true
      video.preload = 'auto'
      video.src = URL.createObjectURL(fileCopy)
      video.style.position = 'fixed'; video.style.left = '10px'; video.style.bottom = '10px'; video.style.width = '200px'; video.style.zIndex = '9999'; video.style.background = 'black'
      document.body.appendChild(video)
      await new Promise(r => { video.onloadedmetadata = r; setTimeout(r, 5000) })
      video.currentTime = c.start
      await new Promise(r => { video.onseeked = r; setTimeout(r, 800) })
      try { await video.play() } catch { video.muted = true; try { await video.play() } catch {} }
      const stream = video.captureStream()
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2500000 })
      const chunks = []
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      const stopped = new Promise(r => rec.onstop = r)
      rec.start(250)
      await new Promise(r => {
        const startedAt = Date.now()
        const maxWait = (clipLen + 8) * 1000
        const check = () => {
          if (video.currentTime >= c.end || video.ended) r()
          else if (Date.now() - startedAt > maxWait) r()
          else setTimeout(check, 200)
        }
        check()
      })
      rec.stop()
      await stopped
      try { video.pause(); video.remove() } catch {}
      allChunks.push(...chunks)
      // Small gap between clips so timestamps reset cleanly
      await new Promise(r => setTimeout(r, 300))
    }
    return new Blob(allChunks, { type: 'video/webm' })
  }

  async function generateHighlight() {
    if (!file) return alert('Choose a video first')
    try {
      setHighlightUrl(null)
      setStatus('Step 1/3: Copying file into memory so phone cannot lock it...')
      let fileCopy
      try {
        const buf = await file.arrayBuffer()
        fileCopy = new Blob([buf], { type: file.type || 'video/mp4' })
      } catch (e) {
        throw new Error('Phone lost the file. Please tap Choose File again and retry right away. ' + e.message)
      }
      setStatus('Step 1/3: Decoding audio FAST...')
      const arrayBuf = await fileCopy.arrayBuffer()
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)()
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuf.slice(0))
      const duration = audioBuffer.duration || 60
      const totalMins = Math.round(duration / 60)
      setStatus(`Decoded ${totalMins} mins! Step 2/3: Transcribing...`)

      let transcript = ''
      const CHUNK_SEC = 30
      const totalChunks = Math.ceil(duration / CHUNK_SEC)
      let skipped = 0
      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SEC
        setStatus(`Transcribing ${i+1}/${totalChunks} (${Math.round(start/60)}min / ${totalMins}min)...`)
        let text = ''
        let ok = false
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
          try {
            const wav = audioBufferToWav(audioBuffer, start, Math.min(start + CHUNK_SEC, duration))
            if (!wav || wav.size < 1000) throw new Error('Audio too small')
            const res = await fetch(`${WORKER}/transcribe`, { method: 'POST', body: wav })
            const tData = await res.json()
            if (tData.error) throw new Error('Whisper: ' + tData.error)
            text = tData.text || tData.result?.text || ''
            if (text.length > 50 && new Set(text.split(' ')).size < 3) text = '[unclear audio]'
            ok = true
          } catch (err) {
            console.log('Chunk failed', err.message)
            if (attempt === 1) { skipped++; await new Promise(r => setTimeout(r, 300)) }
          }
        }
        if (ok) {
          transcript += `\n[${start}s-${start+CHUNK_SEC}s] ${text}`
          setTranscriptPreview(transcript.slice(-400))
        }
      }
      try { audioCtx.close() } catch {}
      if (!transcript.trim()) throw new Error('No audio could be transcribed')
      setStatus('Step 3/3: Picking best moments...')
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
      }
      setStatus(`AI picked ${clips.length} clips. Loading FFmpeg...`)

      // --- Try FFmpeg CUT MODE with progress + timeout, fallback to isolated recorder ---
      let highlightBlob = null
      let usedFFmpeg = false
      try {
        const ffmpegJob = (async () => {
          const { FFmpeg } = await import(/* webpackIgnore: true */ 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/+esm')
          const { fetchFile } = await import(/* webpackIgnore: true */ 'https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/+esm')
          const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm'
          setStatus('Downloading FFmpeg core (30MB, one-time)...')
          const coreBytes = await fetchWithProgress(`${base}/ffmpeg-core.js`, 'FFmpeg core.js', s => setStatus(s))
          const wasmBytes = await fetchWithProgress(`${base}/ffmpeg-core.wasm`, 'FFmpeg core.wasm', s => setStatus(s))
          const coreJsBlob = URL.createObjectURL(new Blob([coreBytes], { type: 'text/javascript' }))
          const wasmBlob = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }))
          const ffmpeg = new FFmpeg()
          ffmpeg.on('log', ({ message }) => console.log(message))
          setStatus('Starting FFmpeg engine...')
          await ffmpeg.load({ coreURL: coreJsBlob, wasmURL: wasmBlob, classWorkerURL: coreJsBlob })
          setStatus(`FFmpeg ready. Cutting ${clips.length} clips with perfect sync...`)
          await ffmpeg.writeFile('input.mp4', await fetchFile(fileCopy))
          const clipFiles = []
          for (let i = 0; i < clips.length; i++) {
            const c = clips[i]
            const dur = Math.max(1, c.end - c.start)
            const outName = `clip${i}.mp4`
            setStatus(`Cutting clip ${i+1}/${clips.length} (${Math.round(c.start)}s, ${Math.round(dur)}s)...`)
            await ffmpeg.exec(['-ss', String(c.start), '-i', 'input.mp4', '-t', String(dur), '-c', 'copy', '-avoid_negative_ts', 'make_zero', outName])
            clipFiles.push(outName)
          }
          const listContent = clipFiles.map(f => `file '${f}'`).join('\n')
          await ffmpeg.writeFile('list.txt', new TextEncoder().encode(listContent))
          setStatus('Joining clips into highlight.mp4...')
          await ffmpeg.exec(['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', 'highlight.mp4'])
          const data = await ffmpeg.readFile('highlight.mp4')
          try { await ffmpeg.terminate() } catch {}
          return new Blob([data.buffer], { type: 'video/mp4' })
        })()
        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('FFmpeg timeout')), 90000))
        highlightBlob = await Promise.race([ffmpegJob, timeout])
        usedFFmpeg = true
      } catch (ffErr) {
        console.log('FFmpeg failed, using fallback recorder:', ffErr)
        setStatus('FFmpeg took too long / failed. Using fallback recorder (isolated clips)...')
        highlightBlob = await recordWithRecorder(fileCopy, clips, setStatus)
      }

      const url = URL.createObjectURL(highlightBlob)
      setHighlightUrl(url)
      setStatus(`Done! Highlight ready - ${clips.length} clips ${usedFFmpeg ? '(FFmpeg cut, perfect sync, .mp4)' : '(fallback recorder)'}. Skipped ${skipped} bad chunks.`)
    } catch (e) {
      setStatus('Highlight ERROR: ' + (e?.message || String(e)))
      console.error(e)
    }
  }

  return (
    <div style={{ maxWidth:500, margin:'40px auto', padding:20, fontFamily:'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize:13, color:'#555' }}>Fast mode: decodes audio without playing. FFmpeg cut = perfect sync + .mp4.</p>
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
          <a href={highlightUrl} download={highlightUrl.endsWith('.mp4') ? 'highlight.mp4' : 'highlight.webm'} style={{display:'inline-block', marginTop:10, padding:'12px 20px', background:'black', color:'white', borderRadius:8, textDecoration:'none'}}>Download Highlight ⬇️</a>
        </div>
      )}
    </div>
  )
}
