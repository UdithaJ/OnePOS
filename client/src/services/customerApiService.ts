import axios from 'axios'

export interface CustomerPayload {
  title?: string
  firstName: string
  lastName: string
  mobileNumber: string
  addressLine1: string
  addressLine2?: string
  city: string
  state: string
  postalCode: string
}

export async function getAllCustomers() {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.get(`${baseUrl}/api/customers`)
  return response.data
}

export interface PaginationParams {
  page: number
  limit: number
  sort?: string
  order?: 'asc' | 'desc'
}

export interface Paginated<T = any> {
  items: T[]
  total: number
  page: number
  limit: number
}

export async function getCustomersPaginated(params: PaginationParams): Promise<Paginated> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.get(`${baseUrl}/api/customers/paginated`, { params })
  return response.data
}

export async function createCustomer(payload: CustomerPayload) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.post(`${baseUrl}/api/customers`, payload)
  return response.data
}

export async function sendOtp(mobileNumber: string, customer?: CustomerPayload) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.post(`${baseUrl}/api/customers/send-otp`, { mobileNumber, customer })
  return response.data
}

export async function verifyOtp(mobileNumber: string, otp: string) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.post(`${baseUrl}/api/customers/verify-otp`, { mobileNumber, otp })
  return response.data
}

export async function updateCustomer(id: string, payload: CustomerPayload) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.put(`${baseUrl}/api/customers/${id}`, payload)
  return response.data
}

export async function deleteCustomer(id: string) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.delete(`${baseUrl}/api/customers/${id}`)
  return response.data
}

export interface CustomerProfileSummary {
  totalOrders: number
  totalSpent: number
  outstandingBalance: number
  lastOrderDate: string | null
}

export interface CustomerOrderRow {
  _id: string
  orderNo: number
  createdDate: string
  deliveryDate: string
  status: string
  paymentStatus?: string
  netAmount: number
  paidAmount: number
  dueAmount: number
}

export interface CustomerPaymentRow {
  _id: string
  date: string
  orderId: string
  orderNo: number | null
  type: string
  paymentMethod: string
  amount: number
}

export interface CustomerProfile {
  customer: CustomerPayload & { _id: string }
  summary: CustomerProfileSummary
  orderHistory: CustomerOrderRow[]
  paymentHistory: CustomerPaymentRow[]
}

export async function getCustomerProfile(id: string): Promise<CustomerProfile> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL || ''
  const response = await axios.get(`${baseUrl}/api/customers/${id}/profile`)
  return response.data
}
