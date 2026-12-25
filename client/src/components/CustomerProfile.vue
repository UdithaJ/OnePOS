<template>
  <div class="p-6">
    <div class="flex items-center gap-3 mb-6">
      <v-btn icon="mdi-arrow-left" size="small" variant="text" title="Back to customers" @click="goBack" />
      <h2 class="text-2xl font-semibold text-gray-900 flex items-center gap-3">
        <span class="w-1 h-7 bg-[#0f766e] rounded-full inline-block"></span>
        {{ profile ? customerName : 'Customer Profile' }}
      </h2>
    </div>

    <div v-if="loading">
      <v-skeleton-loader type="card" class="mb-4" style="border-radius: 12px;" />
      <v-skeleton-loader type="table" style="border-radius: 12px;" />
    </div>

    <v-alert v-else-if="errorMsg" type="error" variant="tonal" class="mb-4">
      {{ errorMsg }}
    </v-alert>

    <template v-else-if="profile">
      <!-- Details -->
      <v-card class="rounded-xl mb-6 cp-card" elevation="0">
        <div class="cp-card__header">Customer Details</div>
        <div class="cp-details">
          <div>
            <div class="cp-label">Name</div>
            <div class="cp-value">{{ [profile.customer.title, customerName].filter(Boolean).join(' ') }}</div>
          </div>
          <div>
            <div class="cp-label">Mobile</div>
            <div class="cp-value">{{ profile.customer.mobileNumber }}</div>
          </div>
          <div class="cp-details__address">
            <div class="cp-label">Address</div>
            <div class="cp-value">{{ address || '-' }}</div>
          </div>
        </div>
      </v-card>

      <!-- Headline figures -->
      <div class="cp-stats mb-6">
        <div class="cp-stat">
          <v-icon color="teal-darken-2" class="mb-1">mdi-clipboard-list-outline</v-icon>
          <div class="cp-stat__label">Total Orders</div>
          <div class="cp-stat__value">{{ profile.summary.totalOrders }}</div>
        </div>
        <div class="cp-stat">
          <v-icon color="teal-darken-2" class="mb-1">mdi-cash-multiple</v-icon>
          <div class="cp-stat__label">Total Amount Spent</div>
          <div class="cp-stat__value">{{ formatAmount(profile.summary.totalSpent) }}</div>
        </div>
        <div class="cp-stat" :class="{ 'cp-stat--owing': profile.summary.outstandingBalance > 0 }">
          <v-icon :color="profile.summary.outstandingBalance > 0 ? 'red-darken-2' : 'teal-darken-2'" class="mb-1">mdi-scale-balance</v-icon>
          <div class="cp-stat__label">Outstanding Balance</div>
          <div class="cp-stat__value">{{ formatAmount(profile.summary.outstandingBalance) }}</div>
        </div>
        <div class="cp-stat">
          <v-icon color="teal-darken-2" class="mb-1">mdi-calendar-clock</v-icon>
          <div class="cp-stat__label">Last Order Date</div>
          <div class="cp-stat__value">{{ formatDate(profile.summary.lastOrderDate) }}</div>
        </div>
      </div>
      <p class="text-xs text-gray-500 mb-6 -mt-3">
        Cancelled orders are listed in the history but not counted in these figures.
        Total spent is the money received in payments.
      </p>

      <!-- Histories -->
      <v-card class="rounded-xl cp-card" elevation="0">
        <v-tabs v-model="tab" color="teal-darken-2">
          <v-tab value="orders">Order History ({{ profile.orderHistory.length }})</v-tab>
          <v-tab value="payments">Payment History ({{ profile.paymentHistory.length }})</v-tab>
        </v-tabs>
        <v-divider />

        <v-window v-model="tab">
          <v-window-item value="orders">
            <v-data-table
              :headers="orderHeaders"
              :items="profile.orderHistory"
              :items-per-page="10"
              density="comfortable"
              no-data-text="This customer has no orders yet."
            >
              <template #item.createdDate="{ item }">{{ formatDate(item.createdDate) }}</template>
              <template #item.deliveryDate="{ item }">{{ formatDate(item.deliveryDate) }}</template>
              <template #item.status="{ item }">
                <v-chip size="small" variant="tonal" :color="STATUS_COLORS[item.status] || 'grey'">
                  {{ STATUS_LABELS[item.status] || item.status }}
                </v-chip>
              </template>
              <template #item.paymentStatus="{ item }">
                {{ PAYMENT_STATUS_LABELS[item.paymentStatus || ''] || '-' }}
              </template>
              <template #item.netAmount="{ item }">{{ formatAmount(item.netAmount) }}</template>
              <template #item.paidAmount="{ item }">{{ formatAmount(item.paidAmount) }}</template>
              <template #item.dueAmount="{ item }">
                <span :class="{ 'text-red-darken-2 font-weight-medium': item.dueAmount > 0 }">{{ formatAmount(item.dueAmount) }}</span>
              </template>
            </v-data-table>
          </v-window-item>

          <v-window-item value="payments">
            <v-data-table
              :headers="paymentHeaders"
              :items="profile.paymentHistory"
              :items-per-page="10"
              density="comfortable"
              no-data-text="No payments have been received from this customer."
            >
              <template #item.date="{ item }">{{ formatDateTime(item.date) }}</template>
              <template #item.orderNo="{ item }">{{ item.orderNo ?? '-' }}</template>
              <template #item.type="{ item }">{{ PAYMENT_TYPE_LABELS[item.type] || item.type }}</template>
              <template #item.paymentMethod="{ item }">{{ PAYMENT_METHOD_LABELS[item.paymentMethod] || item.paymentMethod }}</template>
              <template #item.amount="{ item }">{{ formatAmount(item.amount) }}</template>
            </v-data-table>
          </v-window-item>
        </v-window>
      </v-card>
    </template>
  </div>
</template>

<script lang="ts" setup>
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getCustomerProfile, type CustomerProfile } from '@/services/customerApiService'
import { formatAmount } from '@/utils/number'
import { formatDate } from '@/utils/reportFormat'

const route = useRoute()
const router = useRouter()

const profile = ref<CustomerProfile | null>(null)
const loading = ref(false)
const errorMsg = ref('')
const tab = ref<'orders' | 'payments'>('orders')

const STATUS_LABELS: Record<string, string> = {
  todo: 'To Do', done: 'Done', cancelled: 'Cancelled', delivered: 'Delivered',
}
const STATUS_COLORS: Record<string, string> = {
  todo: 'blue', done: 'teal', cancelled: 'grey', delivered: 'green',
}
const PAYMENT_STATUS_LABELS: Record<string, string> = {
  unpaid: 'Unpaid', partial: 'Partial', paid: 'Paid',
}
const PAYMENT_TYPE_LABELS: Record<string, string> = {
  advance: 'Advance', full_payment: 'Full Payment', settlement: 'Settlement',
}
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash', bank: 'Bank',
}

const orderHeaders = [
  { title: 'Order No', key: 'orderNo', align: 'start' as const },
  { title: 'Order Date', key: 'createdDate', align: 'start' as const },
  { title: 'Delivery Date', key: 'deliveryDate', align: 'start' as const },
  { title: 'Status', key: 'status', align: 'start' as const },
  { title: 'Payment', key: 'paymentStatus', align: 'start' as const },
  { title: 'Amount', key: 'netAmount', align: 'end' as const },
  { title: 'Paid', key: 'paidAmount', align: 'end' as const },
  { title: 'Due', key: 'dueAmount', align: 'end' as const },
]

const paymentHeaders = [
  { title: 'Date', key: 'date', align: 'start' as const },
  { title: 'Order No', key: 'orderNo', align: 'start' as const },
  { title: 'Type', key: 'type', align: 'start' as const },
  { title: 'Method', key: 'paymentMethod', align: 'start' as const },
  { title: 'Amount', key: 'amount', align: 'end' as const },
]

const customerName = computed(() => {
  const c = profile.value?.customer
  return c ? [c.firstName, c.lastName].filter(Boolean).join(' ') : ''
})

const address = computed(() => {
  const c = profile.value?.customer
  if (!c) return ''
  return [c.addressLine1, c.addressLine2, c.city, c.state, c.postalCode].filter(Boolean).join(', ')
})

function formatDateTime(value: unknown): string {
  if (!value) return '-'
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) return '-'
  return `${formatDate(value)} ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

async function load(id: string) {
  loading.value = true
  errorMsg.value = ''
  profile.value = null
  try {
    profile.value = await getCustomerProfile(id)
  } catch (err) {
    errorMsg.value = (err as any)?.response?.data?.message || 'Failed to load the customer profile.'
  } finally {
    loading.value = false
  }
}

function goBack() {
  router.push({ name: 'Customers' })
}

watch(() => route.params.id, (id) => {
  if (id) load(String(id))
}, { immediate: true })
</script>

<style scoped>
.cp-card {
  border: 1px solid #e5e7eb;
}
.cp-card__header {
  background: #0d3d38;
  color: #fff;
  font-weight: 600;
  padding: 12px 20px;
}
.cp-details {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  padding: 16px 20px;
}
.cp-label {
  font-size: 12px;
  color: #6b7280;
  margin-bottom: 2px;
}
.cp-value {
  font-size: 15px;
  color: #111827;
  font-weight: 500;
}
.cp-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}
.cp-stat {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  padding: 16px 20px;
}
.cp-stat--owing {
  border-color: #fca5a5;
  background: #fef2f2;
}
.cp-stat__label {
  font-size: 13px;
  color: #6b7280;
}
.cp-stat__value {
  font-size: 22px;
  font-weight: 700;
  color: #111827;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 900px) {
  .cp-details,
  .cp-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
