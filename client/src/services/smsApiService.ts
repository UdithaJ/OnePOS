import axios from 'axios'

// Recipients per batch. Must match BULK_BATCH_SIZE in
// main/services/messaging.service.js, so one request here is one Notify.lk
// request on the server.
export const SMS_BATCH_SIZE = 100

// Provider errors that would fail every remaining batch the same way
// (bad token, no balance, missing scope).
const FATAL_PROVIDER_STATUSES = [401, 402, 403]

export interface SmsErrorInfo {
  status?: number | null
  code?: string
  message?: string
}

export interface BulkSmsResult {
  requested: number
  sent: number
  failed: number
  skipped: string[]
  error?: SmsErrorInfo
  batches?: { error?: SmsErrorInfo; failureReason?: string | null }[]
  notSent?: { to: string; status: number | null; code: string }[]
}

const NETWORK_ERROR = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ECONNABORTED|ENETUNREACH|network_error|socket hang up|timed? ?out/i

// Plain wording for shop staff. The provider's own text is technical (e.g.
// "Send it as: Authorization: Bearer <token>") and can name internal hosts;
// the server log keeps it.
export function describeSmsError(e?: SmsErrorInfo | null): string {
  const status = e?.status ?? null
  const text = `${e?.code || ''} ${e?.message || ''}`
  if (status === 401) return 'SMS account not connected. Check the Notify.lk API token.'
  if (status === 403) return 'The Notify.lk API token is not allowed to send SMS.'
  if (status === 402 || /balance|credit/i.test(text)) return 'Not enough SMS credit in the Notify.lk account.'
  if (status === 429) return 'Notify.lk is busy. Try again in a few minutes.'
  if (status !== null && status >= 500) return 'Notify.lk is not available right now. Try again later.'
  if (status === 400 || status === 422) return 'Notify.lk rejected this batch. Check the sender ID and the numbers.'
  if (NETWORK_ERROR.test(text)) return 'Could not connect. Check the internet connection.'
  return 'This batch could not be sent. See the server log for details.'
}

// A batch Notify.lk accepted but did not send (campaign "failed").
function describeFailureReason(reason: string): string {
  if (/balance|credit/i.test(reason)) return describeSmsError({ code: reason })
  return 'Notify.lk did not send this batch. Check the Notify.lk dashboard.'
}

// Why one number did not go out (a whole-batch error, or a message Notify.lk
// marked failed).
function describeNumberFailure(n: { status: number | null; code: string }): string {
  if (n.status || /balance|credit/i.test(n.code) || NETWORK_ERROR.test(n.code)) return describeSmsError(n)
  return 'Notify.lk did not accept this number.'
}

function toNotSent(list?: BulkSmsResult['notSent']) {
  return list?.map(n => ({ to: n.to, reason: describeNumberFailure(n) }))
}

// Numbers compared on their last 9 digits, so 0771234567 and +94771234567 match.
const last9 = (phone: string) => phone.replace(/\D/g, '').slice(-9)

export interface NotSentRow {
  batch: number
  customer: string
  mobile: string
  status: 'Invalid number' | 'Failed' | 'Not sent'
  reason: string
}

// Every selected customer the SMS did not go to, for the export. Customers
// left out before sending because they share a number with another selected
// customer are not listed.
export function notSentRows(
  progress: BulkSmsProgress,
  customerById: Map<string, { fullName?: string; mobileNumber?: string }>,
): NotSentRow[] {
  const rows: NotSentRow[] = []
  for (const b of progress.batches) {
    const failedByNumber = new Map((b.notSent || []).map(n => [last9(n.to), n.reason]))
    for (const id of b.customerIds) {
      const c = customerById.get(id)
      const mobile = String(c?.mobileNumber || '')
      const row = { batch: b.index, customer: c?.fullName || '', mobile }
      if (b.state === 'not-sent' || b.state === 'pending') {
        rows.push({ ...row, status: 'Not sent', reason: b.error || 'Not sent' })
      } else if (b.invalidNumbers.includes(mobile)) {
        rows.push({ ...row, status: 'Invalid number', reason: 'Not a valid Sri Lankan mobile number.' })
      } else if (b.notSent) {
        const reason = failedByNumber.get(last9(mobile))
        if (reason) rows.push({ ...row, status: 'Failed', reason })
      } else if (b.state === 'failed') {
        // No per-number detail (e.g. the app server failed): the whole batch.
        rows.push({ ...row, status: 'Failed', reason: b.error || 'Failed' })
      }
    }
  }
  return rows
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
  // For the "not sent" export only; not shown on the page.
  customerIds: string[]
  invalidNumbers: string[] // as stored on the customer
  notSent?: { to: string; reason: string }[] // undefined: the server gave no per-number detail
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
    batches: groups.map((g, i) => ({
      index: i + 1, size: g.length, state: 'pending', sent: 0, failed: 0, skipped: 0,
      customerIds: g, invalidNumbers: [],
    })),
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
      batch.invalidNumbers = r.skipped || []
      batch.notSent = toNotSent(r.notSent)
      batch.state = r.failed > 0 && r.sent === 0 ? 'failed' : 'done'
      if (r.failed > 0) {
        const reason = r.batches?.find(b => b.error || b.failureReason)
        batch.error = reason?.error
          ? describeSmsError(reason.error)
          : reason?.failureReason
            ? describeFailureReason(reason.failureReason)
            : `${r.failed} not accepted by the SMS provider`
      }
    } catch (err: any) {
      const data = err?.response?.data as Partial<BulkSmsResult> & { message?: string } | undefined
      batch.state = 'failed'
      batch.sent = data?.sent || 0
      batch.skipped = data?.skipped?.length || 0
      batch.invalidNumbers = data?.skipped || []
      batch.notSent = toNotSent(data?.notSent)
      batch.failed = data?.failed ?? batch.size - batch.skipped
      if (data?.error) batch.error = describeSmsError(data.error) // provider error
      else if (!err?.response) batch.error = 'Could not reach the app server.'
      // The app server itself failed (e.g. database unreachable): its status is
      // not a provider status, so only the text is used.
      else batch.error = describeSmsError({ code: err?.code, message: data?.message })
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
