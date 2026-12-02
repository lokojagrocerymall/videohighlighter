'use client'
import { useState, useRef } from 'react'
import { createClient } from '@supabase/supabase-js'
import * as tus from 'tus-js-client'

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)

export default function Home() {
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState(0)
  const [highlight, setHighlight] = useState(null)
  const uploadRef = useRef(null)

  function formatMB(bytes) {
    return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  }

  function formatSize(bytes) {
    if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  }

  async function handleUpload() {
    if (!file) return alert('Choose a video first')

    // No hard limit - any size allowed. Just warn if very big.
    if (file.size > 2 * 1024 * 1024 * 1024) {
      const ok = confirm(`This video is ${formatSize(file.size)} - that's very big and will use a lot of data. Continue?`)
      if (!ok) return
    }

    const fileName = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.-]/g, '_')
    setStatus(`Starting upload: 0 / ${formatSize(file.size)}`)
    setProgress(0)

    const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const endpoint = `${projectUrl}/storage/v1/upload/resumable`

    // Adaptive chunk size: bigger file = bigger chunks, so it stays fast
    const chunkSize = file.size > 1024 * 1024 * 1024
      ? 10 * 1024 * 1024 // >1GB -> 10MB chunks
      : 5 * 1024 * 1024  // smaller -> 5MB chunks

    const upload = new tus.Upload(file, {
      endpoint,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
      metadata: {
        bucketName: 'videos',
        objectName: fileName,
        contentType: file.type || 'video/mp4',
        cacheControl: '3600',
      },
      headers: {
        authorization: `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      },
      chunkSize,
      onBeforeRequest: (req) => {
        const xhr = req.getUnderlyingObject()
        xhr.setRequestHeader('x-upsert', 'true')
      },
      onError: (error) => {
        setStatus(`Paused: ${error.message}. Tap Resume - you will NOT lose uploaded data.`)
      },
      onProgress: (bytesUploaded, bytesTotal) => {
        const pct = Math.round((bytesUploaded / bytesTotal) * 100)
        setProgress(pct)
        setStatus(`Uploading: ${formatSize(bytesUploaded)} / ${formatSize(bytesTotal)} - ${pct}% - If it fails, tap Resume`)
      },
      onSuccess: async () => {
        setStatus('Uploaded! AI is working... Keep this page open. You can also come back later.')
        const { data: urlData } = supabase.storage.from('videos').getPublicUrl(fileName)
        const { data: inserted, error } = await supabase.from('videos').insert({ title: file.name, original_url: urlData.publicUrl, status: 'uploaded' }).select().single()
        if (error) return setStatus('Saved failed: ' + error.message)
        waitForHighlight(inserted.id)
      },
    })

    const previousUploads = await upload.findPreviousUploads()
    if (previousUploads.length > 0) {
      upload.resumeFromPreviousUpload(previousUploads[0])
      setStatus('Resuming from where it stopped...')
    }

    uploadRef.current = upload
    upload.start()
  }

  function handlePause() {
    if (uploadRef.current) {
      uploadRef.current.abort()
      setStatus(`Paused at ${progress}%. Tap Resume to continue - no data lost.`)
    }
  }

  function handleResume() {
    if (uploadRef.current) {
      setStatus('Resuming...')
      uploadRef.current.start()
    } else {
      handleUpload()
    }
  }

  async function waitForHighlight(videoId) {
    const interval = setInterval(async () => {
      const { data } = await supabase.from('videos').select('*').eq('id', videoId).single()
      if (data?.status === 'done') {
        clearInterval(interval)
        setStatus('Done! Your highlight is ready.')
        setHighlight(data.highlight_url)
      }
      if (data?.status === 'failed') {
        clearInterval(interval)
        setStatus('Failed in processing, not upload. Your upload is safe, try again without re-uploading.')
      }
    }, 20000)
  }

  return (
    <div style={{ maxWidth: 500, margin: '40px auto', padding: 20, fontFamily: 'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <p style={{ fontSize: 13, color: '#555' }}>Data-saver mode: Uploads in chunks. If network fails, it resumes - no restart from 0. Any size works.</p>
      <input type="file" accept="video/*" onChange={e => { setFile(e.target.files[0]); setProgress(0); setStatus('') }} />
      {file && <p style={{ fontSize: 14 }}>Selected: {file.name} - {formatSize(file.size)}</p>}
      <br />
      <button onClick={handleUpload} style={{ padding: '12px 20px', background: 'black', color: 'white', borderRadius: 8, border: 'none', marginRight: 8 }}>Upload & Get Highlight</button>
      <button onClick={handlePause} style={{ padding: '12px 16px', background: '#eee', borderRadius: 8, border: 'none', marginRight: 8 }}>Pause</button>
      <button onClick={handleResume} style={{ padding: '12px 16px', background: '#0a7', color: 'white', borderRadius: 8, border: 'none' }}>Resume</button>
      <p>{status}</p>
      {progress > 0 && (
        <div style={{ background: '#eee', height: 12, borderRadius: 6 }}>
          <div style={{ width: `${progress}%`, background: 'black', height: 12, borderRadius: 6 }} />
        </div>
      )}
      {progress > 0 && <p>{progress}% uploaded</p>}
      {highlight && <video src={highlight} controls style={{ width: '100%', marginTop: 20 }} />}
    </div>
  )
}
