<template>
  <!-- The page fills the screen below the app bar and above the on-screen
       keyboard (--osk-h while it is open). The card scrolls on its own, with
       the batch summary and Send pinned at the bottom. -->
  <div class="bulk-sms-page p-6">
    <h2 class="text-2xl font-semibold text-gray-900 mb-6 flex items-center gap-3" style="flex: none;">
      <span class="w-1 h-7 bg-[#0f766e] rounded-full inline-block"></span>
      Bulk SMS
    </h2>

    <div class="flex gap-6" style="flex: 1 1 auto; min-height: 0;">
      <!-- Composer -->
      <v-card class="rounded-xl overflow-hidden pos-dialog" style="border: 1px solid #e5e7eb; flex: 1 1 0; min-width: 0;">
        <div class="pos-dialog__header bg-[#0d3d38] text-white px-6 py-4">
          <span class="text-base font-semibold">Message &amp; Recipients</span>
        </div>
        <div class="pos-dialog__body px-6 py-6 flex flex-col">
          <v-textarea
            v-model="smsMessage"
            label="Message"
            placeholder="Type your SMS message here…"
            :counter="smsMeta.singleMax"
            rows="3"
            no-resize
            variant="outlined"
            class="mb-2"
            style="flex: none;"
            :disabled="running"
            :hint="`${smsMeta.length}/${smsMeta.singleMax} characters`"
            persistent-hint
            :error="smsMeta.overLimit"
            :error-messages="smsMeta.overLimit ? [`Message exceeds one SMS (${smsMeta.singleMax} chars for ${smsMeta.encoding}). Shorten it to send.`] : []"
          />

          <div class="flex items-center justify-between mb-3" style="flex: none;">
            <span class="text-sm font-medium text-gray-700">Select Customers</span>
            <v-text-field
              v-model="customerSearch"
              placeholder="Search…"
              prepend-inner-icon="mdi-magnify"
              density="compact"
              variant="outlined"
              hide-details
              style="max-width: 220px;"
            />
          </div>

          <v-data-table
            v-model="selectedCustomers"
            :items="customers"
            :headers="customerHeaders"
            :search="customerSearch"
            item-value="_id"
            show-select
            fixed-header
            density="compact"
            class="rounded-lg"
            :class="{ 'pointer-events-none opacity-60': running }"
            style="border: 1px solid #e5e7eb; flex: 1 1 auto; min-height: 160px;"
          />
        </div>
        <div class="pos-dialog__actions" style="justify-content: space-between;">
          <span class="text-sm text-gray-600">
            {{ selectedCustomers.length }} customer(s) selected
            <template v-if="recipientIds.length">
              · <strong>{{ batchCount }} batch{{ batchCount === 1 ? '' : 'es' }}</strong>
              of up to {{ SMS_BATCH_SIZE }}
              <span v-if="duplicateCount" class="text-gray-500">({{ duplicateCount }} duplicate number(s) sent once)</span>
            </template>
          </span>
          <v-btn
            :disabled="running || recipientIds.length === 0 || !smsMessage.trim() || smsMeta.overLimit"
            style="background: #0f766e; color: #ffffff; text-transform: none; font-weight: 600;"
            @click="confirmDialog = true"
          >Send</v-btn>
        </div>
      </v-card>

      <!-- Progress -->
      <v-card class="rounded-xl overflow-hidden pos-dialog" style="border: 1px solid #e5e7eb; width: 400px; flex-shrink: 0;">
        <div class="pos-dialog__header bg-[#0d3d38] text-white px-6 py-4">
          <span class="text-base font-semibold">Progress</span>
        </div>
        <div class="pos-dialog__body px-6 py-6 flex flex-col">
          <div v-if="!progress" class="text-sm text-gray-500">
            <template v-if="batchCount">
              Ready to send {{ recipientIds.length }} customer(s) in
              {{ batchCount }} batch{{ batchCount === 1 ? '' : 'es' }}.
            </template>
            <template v-else>Select customers to see the batches to run.</template>
          </div>

          <template v-else>
            <div class="flex items-center justify-between text-sm mb-2" style="flex: none;">
              <span class="font-medium text-gray-800">{{ statusText }}</span>
              <span class="text-gray-500">{{ progress.current }}/{{ progress.batches.length }}</span>
            </div>
            <v-progress-linear
              :model-value="percent"
              :color="progressColor"
              height="10"
              rounded
              class="mb-4"
              style="flex: none;"
            />

            <div class="grid grid-cols-4 gap-2 mb-4 text-center" style="flex: none;">
              <div class="stat"><div class="stat__value text-[#0f766e]">{{ progress.sent }}</div><div class="stat__label">Sent</div></div>
              <div class="stat"><div class="stat__value text-red-600">{{ progress.failed }}</div><div class="stat__label">Failed</div></div>
              <div class="stat"><div class="stat__value text-amber-600">{{ progress.skipped }}</div><div class="stat__label">Invalid no.</div></div>
              <div class="stat"><div class="stat__value text-gray-600">{{ notSentCount }}</div><div class="stat__label">Not sent</div></div>
            </div>

            <v-alert v-if="progress.stoppedReason" type="warning" color="#b45309" variant="tonal" density="compact" class="mb-3 text-sm" style="flex: none;">
              Stopped: {{ progress.stoppedReason }}
            </v-alert>

            <div class="batch-list" style="flex: 1 1 auto; min-height: 0; overflow-y: auto;">
              <!-- The batch label never shrinks; the error goes on its own
                   wrapped line, readable without hover on the touch screen. -->
              <div
                v-for="b in progress.batches"
                :key="b.index"
                class="py-2 text-sm"
                style="border-bottom: 1px solid #f1f5f9;"
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 whitespace-nowrap" style="flex: none;">
                    <v-progress-circular v-if="b.state === 'sending'" indeterminate size="16" width="2" color="#0f766e" />
                    <v-icon v-else size="18" :color="stateIcon(b.state).color">{{ stateIcon(b.state).icon }}</v-icon>
                    <span class="text-gray-800">Batch {{ b.index }}</span>
                    <span class="text-gray-500">({{ b.size }})</span>
                  </div>
                  <span class="text-gray-600 text-right" style="min-width: 0;">{{ batchText(b) }}</span>
                </div>
                <div
                  v-if="b.error && (b.state === 'failed' || b.state === 'done')"
                  class="batch-error mt-1 text-xs text-red-600"
                >{{ b.error }}</div>
              </div>
            </div>
          </template>
        </div>
        <div class="pos-dialog__actions">
          <v-btn
            v-if="running"
            variant="outlined"
            :disabled="stopRequested"
            style="text-transform: none;"
            @click="stopRequested = true"
          >{{ stopRequested ? 'Stopping after this batch…' : 'Stop' }}</v-btn>
          <template v-else-if="progress">
            <v-btn
              variant="outlined"
              prepend-icon="mdi-file-excel-outline"
              :disabled="notSent.length === 0"
              style="text-transform: none;"
              @click="exportNotSent"
            >Export failed numbers ({{ notSent.length }})</v-btn>
            <v-btn
              variant="outlined"
              style="text-transform: none;"
              @click="progress = null"
            >Clear</v-btn>
          </template>
        </div>
      </v-card>
    </div>

    <!-- Confirmation dialog -->
    <v-dialog v-model="confirmDialog" max-width="420">
      <v-card class="rounded-xl overflow-hidden pos-dialog">
        <div class="pos-dialog__header bg-[#0d3d38] text-white px-6 py-4">
          <span class="text-base font-semibold">Send SMS Confirmation</span>
        </div>
        <div class="pos-dialog__body px-6 py-5">
          <p class="text-sm text-gray-600 mb-1">
            Recipients: <strong>{{ recipientIds.length }} customer(s)</strong>
          </p>
          <p class="text-sm text-gray-600 mb-3">
            Batches: <strong>{{ batchCount }}</strong> (up to {{ SMS_BATCH_SIZE }} each, sent one after another)
          </p>
          <p class="text-sm font-medium text-gray-700 mb-2">Message:</p>
          <div
            class="bg-gray-50 rounded-lg p-3 text-sm text-gray-800 whitespace-pre-wrap"
            style="border: 1px solid #e5e7eb;"
          >{{ smsMessage }}</div>
        </div>
        <div class="pos-dialog__actions">
          <v-btn
            variant="outlined"
            style="text-transform: none;"
            @click="confirmDialog = false"
          >Cancel</v-btn>
          <v-btn
            style="background: #0f766e; color: #ffffff; text-transform: none; font-weight: 600;"
            @click="start"
          >Start</v-btn>
        </div>
      </v-card>
    </v-dialog>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, onMounted } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { getAllCustomers } from '@/services/customerApiService'
import {
  SMS_BATCH_SIZE,
  notSentRows,
  sendBulkSmsInBatches,
  type BatchProgress,
  type BatchState,
  type BulkSmsProgress,
} from '@/services/smsApiService'
import { smsInfo } from '@/utils/smsEncoding'

const { showToast } = useToast()

const customers = ref<any[]>([])
const selectedCustomers = ref<string[]>([])
const customerSearch = ref('')
const smsMessage = ref('')
const confirmDialog = ref(false)

const running = ref(false)
const stopRequested = ref(false)
const progress = ref<BulkSmsProgress | null>(null)

// Encoding-aware character info for the composer.
const smsMeta = computed(() => smsInfo(smsMessage.value))

const customerHeaders = [
  { title: 'Name', key: 'fullName', sortable: true },
  { title: 'Mobile', key: 'mobileNumber', sortable: false },
  { title: 'City', key: 'city', sortable: true },
]

// The server removes duplicate numbers only within one request, so customers
// sharing a number are dropped here, before the batches are cut.
const recipientIds = computed(() => {
  const byId = new Map(customers.value.map(c => [c._id, c]))
  const seen = new Set<string>()
  const ids: string[] = []
  for (const id of selectedCustomers.value) {
    const phone = String(byId.get(id)?.mobileNumber || '').replace(/\D/g, '').slice(-9)
    if (phone && seen.has(phone)) continue
    if (phone) seen.add(phone)
    ids.push(id)
  }
  return ids
})
const duplicateCount = computed(() => selectedCustomers.value.length - recipientIds.value.length)
const batchCount = computed(() => Math.ceil(recipientIds.value.length / SMS_BATCH_SIZE))

const percent = computed(() =>
  progress.value && progress.value.batches.length
    ? (progress.value.current / progress.value.batches.length) * 100
    : 0,
)
const notSentCount = computed(() =>
  (progress.value?.batches || []).filter(b => b.state === 'not-sent').reduce((n, b) => n + b.size, 0),
)
const progressColor = computed(() => {
  if (!progress.value) return '#0f766e'
  if (progress.value.stoppedReason) return '#d97706'
  return '#0f766e'
})
const statusText = computed(() => {
  const p = progress.value
  if (!p) return ''
  if (running.value) {
    const sending = p.batches.find(b => b.state === 'sending')
    return sending ? `Sending batch ${sending.index} of ${p.batches.length}…` : 'Starting…'
  }
  if (p.stoppedReason) return 'Stopped'
  return p.failed ? 'Finished with errors' : 'Finished'
})

// Hex colours, not Vuetify colour names: the theme is set up with
// `utilities: false`, so names like 'error' or 'warning' render uncoloured.
function stateIcon(state: BatchState) {
  switch (state) {
    case 'done': return { icon: 'mdi-check-circle', color: '#0f766e' }
    case 'failed': return { icon: 'mdi-alert-circle', color: '#dc2626' }
    case 'not-sent': return { icon: 'mdi-minus-circle-outline', color: '#9ca3af' }
    default: return { icon: 'mdi-circle-outline', color: '#d1d5db' }
  }
}

function batchText(b: BatchProgress) {
  switch (b.state) {
    case 'pending': return 'Waiting'
    case 'sending': return 'Sending…'
    case 'not-sent': return 'Not sent'
    case 'failed': return 'Failed'
    case 'done': {
      const parts = [`${b.sent} sent`]
      if (b.failed) parts.push(`${b.failed} failed`)
      if (b.skipped) parts.push(`${b.skipped} invalid`)
      return parts.join(', ')
    }
  }
}

// Customers the SMS did not go to (invalid number, failed, not sent), for the
// export. Kept off the page on purpose; it is only downloaded.
const notSent = computed(() =>
  progress.value && !running.value
    ? notSentRows(progress.value, new Map(customers.value.map(c => [c._id, c])))
    : [],
)

async function exportNotSent() {
  try {
    const mod = await import('xlsx')
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const XLSX: any = mod && (mod as any).default ? (mod as any).default : mod
    const rows = [
      ['Batch', 'Customer', 'Mobile number', 'Status', 'Reason'],
      // Numbers stay text, so Excel keeps the leading 0.
      ...notSent.value.map(r => [r.batch, r.customer, r.mobile, r.status, r.reason]),
    ]
    const ws = XLSX.utils.aoa_to_sheet(rows)
    ws['!cols'] = [{ wch: 7 }, { wch: 28 }, { wch: 15 }, { wch: 15 }, { wch: 60 }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Not sent')
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
    XLSX.writeFile(wb, `bulk-sms-not-sent-${stamp}.xlsx`)
    /* eslint-enable @typescript-eslint/no-explicit-any */
  } catch {
    showToast('Could not export the failed numbers', 'error')
  }
}

async function loadCustomers() {
  try {
    const data = await getAllCustomers()
    customers.value = data.map((c: any) => ({
      ...c,
      fullName: [c.firstName, c.lastName].filter(Boolean).join(' '),
    }))
  } catch {
    showToast('Failed to load customers', 'error')
  }
}

async function start() {
  if (running.value) return
  confirmDialog.value = false
  running.value = true
  stopRequested.value = false
  try {
    const result = await sendBulkSmsInBatches(
      recipientIds.value,
      smsMessage.value,
      (p) => { progress.value = p },
      () => stopRequested.value,
    )
    const notSent = result.failed + result.skipped + notSentCount.value
    if (result.stoppedReason) {
      showToast(`Stopped after sending to ${result.sent} customer(s): ${result.stoppedReason}`, 'warning')
    } else if (notSent) {
      showToast(`SMS sent to ${result.sent} customer(s); ${notSent} could not be sent`, 'warning')
    } else {
      showToast(`SMS sent to ${result.sent} customer(s)`, 'success')
      // Keep the selection and message when anything failed, so it can be retried.
      selectedCustomers.value = []
      smsMessage.value = ''
    }
  } finally {
    running.value = false
    stopRequested.value = false
  }
}

// Leaving the page stops the remaining batches, because the batches are sent
// from here.
onBeforeRouteLeave(() => {
  if (!running.value) return true
  const leave = window.confirm('Bulk SMS is still sending. Leave and stop the remaining batches?')
  if (leave) stopRequested.value = true
  return leave
})

onMounted(loadCustomers)
</script>

<style scoped>
.bulk-sms-page {
  display: flex;
  flex-direction: column;
  height: calc(100vh - var(--v-layout-top, 64px) - var(--osk-h, 0px));
  box-sizing: border-box;
}
.batch-error {
  padding-left: 26px; /* line up under "Batch", past the icon */
  overflow-wrap: anywhere;
}
.stat {
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  padding: 8px 4px;
}
.stat__value {
  font-size: 1.25rem;
  font-weight: 600;
  line-height: 1.2;
}
.stat__label {
  font-size: 0.7rem;
  color: #6b7280;
}
</style>
