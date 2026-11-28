import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dataDir = mkdtempSync(join(tmpdir(), 'opd-concurrency-'))
process.env.OPD_DATA_DIR = dataDir
const { createEnquiryServer, pruneRetention } = await import('./index.mjs')

test('concurrent identical enquiries share one receipt and one record', async () => {
  const server = createEnquiryServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const payload = { name: 'Ade Balogun', phone: '08031234567', city: 'Port Harcourt', projectType: 'interior', message: 'concurrent delivery test', consent: true }
    const send = () => fetch(`${base}/api/quotes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const responses = await Promise.all([send(), send()])
    assert.deepEqual(responses.map((response) => response.status), [201, 201])
    const receipts = await Promise.all(responses.map((response) => response.json()))
    assert.equal(receipts[0].data.reference, receipts[1].data.reference)
    const records = readFileSync(join(dataDir, 'quotes.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(records.length, 1)

    // Run pruning alongside a fresh enquiry. The old record makes pruning take
    // the rewrite path; the new one must survive regardless of scheduling.
    appendFileSync(join(dataDir, 'quotes.jsonl'), JSON.stringify({ receivedAt: '2000-01-01T00:00:00Z' }) + '\n')
    const fresh = { ...payload, message: 'sent during retention' }
    const [response] = await Promise.all([
      fetch(`${base}/api/quotes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fresh) }),
      pruneRetention(),
    ])
    assert.equal(response.status, 201)
    const after = readFileSync(join(dataDir, 'quotes.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.ok(after.some((record) => record.message === fresh.message))
    assert.ok(!after.some((record) => record.receivedAt === '2000-01-01T00:00:00Z'))
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(dataDir, { recursive: true, force: true })
  }
})
