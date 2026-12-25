<template>
  <div class="p-6">
    <h2 class="text-2xl font-semibold text-gray-900 mb-6 flex items-center gap-3">
      <span class="w-1 h-7 bg-[#0f766e] rounded-full inline-block"></span>
      Customers
    </h2>

    <BaseList
      theme="teal"
      title="Customer List"
      :headers="customerHeaders"
      :items="customers"
      server
      :items-length="total"
      :loading="loading"
      :page="page"
      :items-per-page="itemsPerPage"
      @add="onAddCustomer"
      @edit="onEditCustomer"
      @update:options="handleOptions"
    >
      <template #actions="{ item }">
        <v-btn icon="mdi-account-details" size="small" class="mr-2" title="View profile" @click="onViewCustomer(item)" />
        <v-btn icon="mdi-pencil" size="small" class="mr-2" @click="onEditCustomer(item)" />
        <v-btn icon="mdi-delete" size="small" color="error" @click="onDeleteCustomer(item)" />
      </template>
    </BaseList>

    <v-dialog v-model="showForm" max-width="600">
      <template #default>
        <v-card class="rounded-xl overflow-hidden pos-dialog" style="border: none;">
          <div class="pos-dialog__header bg-[#0d3d38] text-white px-6 py-4 flex items-center justify-between">
            <h3 class="text-lg font-semibold">{{ editId ? 'Edit Customer' : 'Register Customer' }}</h3>
            <v-btn
              icon="mdi-close"
              size="small"
              variant="text"
              style="color: rgba(255,255,255,0.8);"
              @click="showForm = false"
            />
          </div>
          <div class="pos-dialog__body px-6 pt-6 pb-2">
            <DynamicForm
              :schema="customerFormSchema"
              :form="form"
              :isValid="isValid"
              :onSubmit="handleSubmit"
              :hideDefaultSubmit="true"
            />
          </div>
          <div class="pos-dialog__actions">
            <v-btn
              variant="outlined"
              style="border-color: #d1d5db; color: #6b7280; text-transform: none;"
              @click="showForm = false"
            >Cancel</v-btn>
            <v-btn
              :disabled="!isValid"
              style="background: #0f766e; color: #fff; text-transform: none; font-weight: 600;"
              @click="handleSubmit"
            >{{ editId ? 'Update' : 'Submit' }}</v-btn>
          </div>
        </v-card>
      </template>
    </v-dialog>
    <v-dialog v-model="showOtpDialog" max-width="400">
      <template #default>
        <v-card class="rounded-xl overflow-hidden pos-dialog">
          <div class="pos-dialog__header bg-[#0d3d38] text-white px-6 py-4">
            <h3 class="text-lg font-semibold">Verify Mobile</h3>
          </div>
          <div class="pos-dialog__body px-6 pt-6 pb-2">
            <label class="block text-sm font-medium text-gray-700 mb-2">Enter OTP</label>
            <v-text-field v-model="otpCode" placeholder="123456" />
          </div>
          <div class="pos-dialog__actions" style="justify-content: space-between;">
            <v-btn variant="text" :loading="resendingOtp" style="color: #0f766e; text-transform: none; font-weight: 600;" @click="resendOtp">Resend OTP</v-btn>
            <div class="flex gap-3">
              <v-btn variant="outlined" style="border-color: #d1d5db; color: #6b7280; text-transform: none;" @click="showOtpDialog = false">Cancel</v-btn>
              <v-btn style="background: #0f766e; color: #fff; text-transform: none; font-weight: 600;" @click="verifyOtpAndCreate">Verify</v-btn>
            </div>
          </div>
        </v-card>
      </template>
    </v-dialog>
    <ConfirmationDialog
      v-model="showDeleteConfirm"
      title="Delete Customer"
      @confirm="confirmDelete"
    >
      Are you sure you want to delete
      <strong>{{ toDelete?.name }}</strong>?
    </ConfirmationDialog>
  </div>
</template>

<script lang="ts" setup>
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { useDynamicForm } from '@/composables/useDynamicForm'
import { getCustomersPaginated, createCustomer, updateCustomer, deleteCustomer, sendOtp, verifyOtp } from '@/services/customerApiService'
import { useAuth } from '@/composables/useAuth'
import { isAdminRole } from '@/constants/roles'
import { defineAsyncComponent } from 'vue'

const BaseList = defineAsyncComponent(() => import('./BaseList.vue'))
const DynamicForm = defineAsyncComponent(() => import('./DynamicForm.vue'))
const ConfirmationDialog = defineAsyncComponent(() => import('./ConfirmationDialog.vue'))

const customerHeaders = [
  { title: 'Name',    key: 'name',         align: 'start' as const },
  { title: 'Mobile',  key: 'mobileNumber', align: 'start' as const },
  { title: 'City',    key: 'city',         align: 'start' as const },
  { title: 'State',   key: 'state',        align: 'start' as const },
  { title: 'Actions', key: 'actions',      align: 'end'   as const, sortable: false },
]

const customers = ref<any[]>([])

// Server-side pagination state
const total = ref(0)
const loading = ref(false)
const page = ref(1)
const itemsPerPage = ref(10)
const sortBy = ref<{ key: string; order: 'asc' | 'desc' }[]>([])

function toItem(c: any) {
  return {
    _id: c._id,
    title: c.title,
    firstName: c.firstName,
    lastName: c.lastName,
    name: [c.firstName, c.lastName].filter(Boolean).join(' '),
    mobileNumber: c.mobileNumber,
    addressLine1: c.addressLine1,
    addressLine2: c.addressLine2 ?? '',
    city: c.city,
    state: c.state,
    postalCode: c.postalCode,
  }
}

async function loadCustomers() {
  loading.value = true
  try {
    const s = sortBy.value[0]
    // 'name' is a composed column; sort by firstName on the server
    const sort = s ? (s.key === 'name' ? 'firstName' : s.key) : undefined
    const res = await getCustomersPaginated({
      page: page.value,
      limit: itemsPerPage.value,
      sort,
      order: s?.order,
    })
    customers.value = (res.items || []).map(toItem)
    total.value = res.total
  } catch {
    showToast('Failed to load customers', 'error')
  } finally {
    loading.value = false
  }
}

function handleOptions(opts: any) {
  page.value = opts.page
  itemsPerPage.value = opts.itemsPerPage
  sortBy.value = opts.sortBy || []
  loadCustomers()
}

const showForm = ref(false)
const editId = ref<string | null>(null)

const customerFormSchema = {
  fields: [
    { name: 'title', label: 'Title', type: 'select', required: true, options: [
      { label: 'Mr', value: 'Mr' },
      { label: 'Ms', value: 'Ms' },
    ] },
    { name: 'firstName', label: 'First Name', type: 'text', required: true },
    { name: 'lastName', label: 'Last Name', type: 'text' },
    { name: 'mobileNumber', label: 'Mobile Number', type: 'text', inputmode: 'tel', required: true, rules: [(v: string) => /^\d{10}$/.test(v) || 'Must be exactly 10 digits'] },
    { name: 'addressLine1', label: 'Address Line 1', type: 'text' },
    { name: 'addressLine2', label: 'Address Line 2', type: 'text' },
    { name: 'city', label: 'City', type: 'text' },
    { name: 'state', label: 'State', type: 'text' },
    { name: 'postalCode', label: 'Postal Code', type: 'text' },
  ]
}

const { form, isValid } = useDynamicForm(customerFormSchema)
const { showToast } = useToast()
const { getUser } = useAuth()

const showDeleteConfirm = ref(false)
const toDelete = ref<any | null>(null)

// OTP flow state
const showOtpDialog = ref(false)
const otpCode = ref('')
const pendingMobile = ref('')
const pendingPayload = ref<any | null>(null)
const resendingOtp = ref(false)

function resetForm() {
  editId.value = null
  customerFormSchema.fields.forEach(f => { form.value[f.name] = '' })
}

function onAddCustomer() {
  resetForm()
  showForm.value = true
}

function onEditCustomer(customer: any) {
  editId.value = customer._id
  customerFormSchema.fields.forEach(f => {
    form.value[f.name] = customer[f.name] ?? ''
  })
  showForm.value = true
}

async function handleSubmit() {
  try {
    const payload = { ...form.value } as any
    if (editId.value) {
      const saved = await updateCustomer(editId.value, payload)
      const idx = customers.value.findIndex(c => c._id === editId.value)
      if (idx !== -1) customers.value[idx] = toItem(saved)
      showToast('Customer updated successfully!', 'success')
    } else if (isAdminRole(getUser()?.userRole)) {
      // Admins add customers directly; the mobile number isn't OTP-verified.
      await createCustomer(payload)
      await loadCustomers()
      showToast('Customer registered successfully!', 'success')
    } else {
      // Start OTP flow: send OTP and create on verification
      await startOtpFlow(payload)
    }
    showForm.value = false
    resetForm()
  } catch (err) {
    // Keep the dialog open so the entered details survive a rejection
    // (e.g. a mobile number already registered to another customer).
    showToast((err as any)?.response?.data?.message || 'Failed to save customer. Please try again.', 'error')
  }
}

async function startOtpFlow(payload: any) {
  try {
    pendingPayload.value = payload
    pendingMobile.value = payload.mobileNumber
    await sendOtp(pendingMobile.value, payload)
    showOtpDialog.value = true
    showToast('OTP sent to mobile number. Please verify.', 'info')
  } catch (err) {
    showToast((err as any)?.response?.data?.message || 'Failed to send OTP. Please try again.', 'error')
    throw err
  }
}

async function resendOtp() {
  if (!pendingMobile.value) return
  resendingOtp.value = true
  try {
    await sendOtp(pendingMobile.value, pendingPayload.value)
    otpCode.value = ''
    showToast('A new OTP has been sent.', 'info')
  } catch (err) {
    showToast((err as any)?.response?.data?.message || 'Failed to resend OTP. Please try again.', 'error')
  } finally {
    resendingOtp.value = false
  }
}

async function verifyOtpAndCreate() {
  try {
    if (!pendingMobile.value) return showToast('No pending mobile number', 'error')
    await verifyOtp(pendingMobile.value, otpCode.value)
    await loadCustomers()
    showToast('Customer registered successfully!', 'success')
    showOtpDialog.value = false
    showForm.value = false
    resetForm()
  } catch (err) {
    showToast((err as any)?.response?.data?.message || 'Incorrect or expired OTP. Please try again.', 'error')
  }
}

function onViewCustomer(customer: any) {
  router.push({ name: 'CustomerProfile', params: { id: customer._id } })
}

function onDeleteCustomer(customer: any) {
  toDelete.value = customer
  showDeleteConfirm.value = true
}

async function confirmDelete() {
  if (!toDelete.value) return
  try {
    await deleteCustomer(toDelete.value._id)
    await loadCustomers()
    showToast('Customer deleted successfully!', 'success')
  } catch {
    showToast('Failed to delete customer. Please try again.', 'error')
  } finally {
    toDelete.value = null
    showDeleteConfirm.value = false
  }
}

// Opens the register-customer modal straight from the dashboard's "New
// Customer" shortcut, which lands here with ?new=1.
const route = useRoute()
const router = useRouter()

onMounted(() => {
  // Read the flag before the replace clears it — route.query is reactive.
  if (route.query.new !== '1') return
  // Drop the flag so a refresh or a back-navigation does not reopen the modal.
  router.replace({ name: 'Customers' })
  onAddCustomer()
})
</script>
