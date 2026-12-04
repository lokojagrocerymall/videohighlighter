import { S3Client, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand } from '@aws-sdk/client-s3'

const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
})

export async function POST(req) {
  try {
    const url = new URL(req.url)
    const action = url.searchParams.get('action')

    if (action === 'putPart') {
      const key = url.searchParams.get('key')
      const uploadId = url.searchParams.get('uploadId')
      const partNumber = parseInt(url.searchParams.get('partNumber'))
      const buf = Buffer.from(await req.arrayBuffer())
      const cmd = new UploadPartCommand({ Bucket: process.env.R2_BUCKET, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: buf, ContentLength: buf.length })
      const res = await s3.send(cmd)
      return Response.json({ etag: res.ETag?.replace(/"/g,'') })
    }

    const { action: bodyAction, key, uploadId, parts } = await req.json()
    const Bucket = process.env.R2_BUCKET
    const act = action || bodyAction

    if (act === 'start') {
      const cmd = new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: 'video/mp4' })
      const res = await s3.send(cmd)
      return Response.json({ uploadId: res.UploadId })
    }
    if (act === 'complete') {
      const cmd = new CompleteMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts } })
      await s3.send(cmd)
      return Response.json({ ok: true, key })
    }
    return Response.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e) {
    console.error('R2 API Error:', e)
    return Response.json({ error: e.message || 'R2 failed' }, { status: 500 })
  }
}
