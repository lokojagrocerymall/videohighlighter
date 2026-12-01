'use client'
import { useState } from 'react'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)

export default function Home() {
  const [file, setFile] = useState(null)
  const [status, setStatus] = useState('')
  const [highlight, setHighlight] = useState(null)

  async function handleUpload() {
    if (!file) return alert('Choose a video first')
    setStatus('Uploading...')
    const fileName = Date.now() + '-' + file.name
    const { error } = await supabase.storage.from('videos').upload(fileName, file)
    if (error) return setStatus('Upload failed: ' + error.message)
    const { data: urlData } = supabase.storage.from('videos').getPublicUrl(fileName)
    const { data: inserted } = await supabase.from('videos').insert({ title: file.name, original_url: urlData.publicUrl, status: 'uploaded' }).select().single()
    setStatus('Uploaded! AI is working... 5-10 mins for 2hr video. Keep this page open.')
    waitForHighlight(inserted.id)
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
        setStatus('Failed, please try again.')
      }
    }, 20000)
  }

  return (
    <div style={{ maxWidth: 500, margin: '40px auto', padding: 20, fontFamily: 'sans-serif' }}>
      <h1>VideoHighlighter 🎬</h1>
      <p>Upload a 2hr video. Get a 30s - 3min highlight.</p>
      <input type="file" accept="video/*" onChange={e => setFile(e.target.files[0])} />
      <br /><br />
      <button onClick={handleUpload} style={{ padding: '12px 20px', background: 'black', color: 'white', borderRadius: 8, border: 'none' }}>Upload & Get Highlight</button>
      <p>{status}</p>
      {highlight && <video src={highlight} controls style={{ width: '100%', marginTop: 20 }} />}
    </div>
  )
}
