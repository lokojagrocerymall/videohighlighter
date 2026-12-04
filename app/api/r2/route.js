import { S3Client, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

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
    const { action, key, uploadId, partNumber, parts } = await req.json()
    const Bucket = process.env.R2_BUCKET

    if (!Bucket || !process.env.R2_ENDPOINT) {
      return Response.json({ error: 'Missing R2 env vars: R2_BUCKET or R2_ENDPOINT' }, { status: 500 })
    }
    if (action === 'start') {
      const cmd = new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: 'video/mp4' })
      const res = await s3.send(cmd)
      return Response.json({ uploadId: res.UploadId })
    }

    if (action === 'sign') {
      const cmd = new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber })
      const url = await getSignedUrl(s3, cmd, { expiresIn: 3600 })
      return Response.json({ url })
    }

    if (action === 'complete') {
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
