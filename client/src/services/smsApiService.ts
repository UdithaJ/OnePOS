import axios from 'axios'

// Recipients per batch. Must match BULK_BATCH_SIZE in
// main/services/messaging.service.js, so one request here is one Notify.lk
// request on the server.
export const SMS_BATCH_SIZE = 100

// Provider errors that would fail every remaining batch the same way
// (bad token, no balance, missing scope).
const FATAL_PROVIDER_STATUSES = [401, 402, 403]

export interface BulkSmsResult {
  requested: number
  sent: number
  failed: number
  skipped: string[]
  error?: { status: number | null; code: string; message: string }
  batches?: { error?: { message?: string }; failureReason?: string | null }[]
}

export async function sendBulkSms(payload: { message: string; customerIds: string[] }) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.post(`${baseUrl}/api/sms/bulk`, payload)
  return response.data as BulkSmsResult
}

export type BatchState = 'pending' | 'sending' | 'done' | 'failed' | 'not-sent'

export interface BatchProgress {
  index: number
  size: number
  state: BatchState
  sent: number
  failed: number
  skipped: number
  error?: string
}

export interface BulkSmsProgress {
  batches: BatchProgress[]
  current: number // batches finished (done, failed or not sent)
  sent: number
  failed: number
  skipped: number
  stoppedReason?: string
}

export function splitIntoBatches<T>(items: T[], size = SMS_BATCH_SIZE): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

// Send the customers in batches, one request at a time (parallel sends from
// one account are rejected by Notify.lk). No retries here: the server already
// retries each batch with the same Idempotency-Key, and a retry from here
// would use a new key and could send and bill twice.
export async function sendBulkSmsInBatches(
  customerIds: string[],
  message: string,
  onProgress: (p: BulkSmsProgress) => void,
  shouldStop: () => boolean = () => false,
): Promise<BulkSmsProgress> {
  const groups = splitIntoBatches(customerIds)
  const progress: BulkSmsProgress = {
    batches: groups.map((g, i) => ({ index: i + 1, size: g.length, state: 'pending', sent: 0, failed: 0, skipped: 0 })),
    current: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  }
  const emit = () => onProgress({ ...progress, batches: progress.batches.map(b => ({ ...b })) })
  emit()

  for (let i = 0; i < groups.length; i += 1) {
    const batch = progress.batches[i]

    if (progress.stoppedReason || shouldStop()) {
      progress.stoppedReason ||= 'Stopped by user'
      for (const b of progress.batches.slice(i)) {
        b.state = 'not-sent'
        b.error = progress.stoppedReason
      }
      progress.current = groups.length
      emit()
      break
    }

    batch.state = 'sending'
    emit()

    try {
      const r = await sendBulkSms({ message, customerIds: groups[i] })
      batch.sent = r.sent
      batch.failed = r.failed
      batch.skipped = r.skipped?.length || 0
      batch.state = r.failed > 0 && r.sent === 0 ? 'failed' : 'done'
      if (r.failed > 0) {
        const reason = r.batches?.find(b => b.error?.message || b.failureReason)
        batch.error = reason?.error?.message || reason?.failureReason || `${r.failed} not accepted by the SMS provider`
      }
    } catch (err: any) {
      const data = err?.response?.data as Partial<BulkSmsResult> & { message?: string } | undefined
      batch.state = 'failed'
      batch.sent = data?.sent || 0
      batch.skipped = data?.skipped?.length || 0
      batch.failed = data?.failed ?? batch.size - batch.skipped
      batch.error = data?.error?.message || data?.message || err?.message || 'Request failed'
      const status = data?.error?.status
      if (status && FATAL_PROVIDER_STATUSES.includes(status)) {
        progress.stoppedReason = batch.error
      }
    }

    progress.sent += batch.sent
    progress.failed += batch.failed
    progress.skipped += batch.skipped
    progress.current = i + 1
    emit()
  }

  return progress
}
