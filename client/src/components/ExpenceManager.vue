<template>
  <div class="cont">
    <h3>Expense Manager</h3>

    <!-- Summary Strip -->
    <div class="summary-bar">
      <div class="sum-card">
        <span class="sum-label">Total</span>
        <span class="sum-val">{{ totalExpenses.toFixed(2) }}</span>
      </div>
      <div class="sum-card paid-card">
        <span class="sum-label">Paid</span>
        <span class="sum-val">{{ paidExpenses.toFixed(2) }}</span>
      </div>
      <div class="sum-card pending-card">
        <span class="sum-label">Pending</span>
        <span class="sum-val">{{ pendingExpenses.toFixed(2) }}</span>
      </div>
    </div>

    <!-- Add Custom Category -->
    <div class="category-box">
      <input v-model="newCategoryName" placeholder="New category (e.g. Vegetables, Gas)" />
      <button class="cat-btn" @click="addExpenseCat">Add category</button>
    </div>

    <!-- Add New Expense -->
    <div class="changes">
      <select v-model="selectedCategory">
        <option value="" disabled>Select Category</option>
        <option v-for="c in categories" :key="c.id" :value="c.name">
          {{ c.name }}
        </option>
      </select>

      <input v-model="description" placeholder="Description (e.g. Chicken, Onion)" />

      <div class="unit-group">
        <input v-model.number="quantity" type="number" step="0.01" min="0" placeholder="Qty (e.g. 5)" />
        <select v-model="unitType" class="unit-select">
          <option value="kg">kg</option>
          <option value="unit">unit</option>
          <option value="g">g</option>
          <option value="L">L</option>
          <option value="pack">pack</option>
        </select>
      </div>

      <input v-model.number="totalAmount" type="number" step="0.01" min="0" placeholder="Total Amount" />

      <select v-model="status">
        <option value="paid">Paid</option>
        <option value="pending">Pending</option>
      </select>

      <button @click="addExpense" class="item-btn">Add Expense</button>
    </div>

    <!-- Filter Row -->
    <div class="filter-row">
      <select v-model="filterCategory">
        <option value="ALL">All Categories</option>
        <option v-for="c in categories" :key="c.id" :value="c.name">{{ c.name }}</option>
      </select>
      <select v-model="filterStatus">
        <option value="ALL">All Status</option>
        <option value="paid">Paid</option>
        <option value="pending">Pending</option>
      </select>
    </div>

    <!-- List Area -->
    <div class="list">
      <div v-if="loading" class="loader-wrap"><AnimationLoader /></div>

      <!-- Category Chips with Delete -->
      <div v-if="!loading && categories.length" class="cat-chips">
        <span v-for="c in categories" :key="c.id" class="chip">
          {{ c.name }}
          <button class="chip-del" @click="deleteExpenseCat(c.id)" title="Delete category">×</button>
        </span>
      </div>

      <!-- Empty State -->
      <div v-if="!loading && filteredExpenses.length === 0" class="empty-msg">
        No expenses recorded yet.
      </div>

      <!-- Expense Records -->
      <div v-if="!loading" v-for="exp in filteredExpenses" :key="exp.id" class="expense-row">
        <div class="exp-main">
          <div class="exp-title">
            <span class="exp-cat">{{ exp.category }}</span>
            <strong>{{ exp.description }}</strong>
          </div>

          <div class="exp-meta">
            <span>{{ exp.quantity }} {{ exp.unit }}</span>
            <span>•</span>
            <span>{{ formatDate(exp.expense_date || exp.created_at) }}</span>
          </div>

          <!-- Separate "By" Section Resolved by Backend -->
          <div class="exp-by-line">
            <span class="by-badge">By {{ exp.created_by }}</span>
            <span v-if="exp.updated_by" class="by-updated">• Updated by {{ exp.updated_by }}</span>
          </div>
        </div>

        <div class="exp-right">
          <div class="exp-amount">{{ Number(exp.total_amount).toFixed(2) }}</div>
          <div class="exp-actions">
            <button
              class="status-badge"
              :class="exp.status === 'paid' ? 'is-paid' : 'is-pending'"
              @click="toggleStatus(exp)"
              title="Tap to switch Paid / Pending"
            >
              {{ exp.status.toUpperCase() }}
            </button>
            <button class="del-btn" @click="deleteExpense(exp.id)">Delete</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { link } from '../assets/Link.js';
import AnimationLoader from './AnimationLoader.vue';

const categories = ref([]);
const expenses = ref([]);
const loading = ref(true);

const newCategoryName = ref('');
const selectedCategory = ref('');
const description = ref('');
const quantity = ref('');
const unitType = ref('kg');
const totalAmount = ref('');
const status = ref('paid');

const filterCategory = ref('ALL');
const filterStatus = ref('ALL');

const userToken = sessionStorage.getItem('userToken');
const shopId = sessionStorage.getItem('shopId');

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${userToken}`,
    'shop-id': shopId,
    'client-uid': userToken
  };
}

onMounted(async () => {
  loading.value = true;
  if (!userToken || !shopId) {
    console.error('No userToken/shopId in sessionStorage');
    loading.value = false;
    return;
  }

  try {
    const response = await fetch(`${link}/gather_expenses`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ user: userToken, shopId: shopId, uid: userToken })
    });

    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Failed to load expenses');

    categories.value = result.categories || [];
    expenses.value = result.expenses || [];
  } catch (err) {
    console.error('Failed to load expenses:', err);
    alert('Load error: ' + err.message);
  } finally {
    loading.value = false;
  }
});

const filteredExpenses = computed(() => {
  return expenses.value.filter(e => {
    const matchCat = filterCategory.value === 'ALL' || e.category === filterCategory.value;
    const matchStatus = filterStatus.value === 'ALL' || e.status === filterStatus.value;
    return matchCat && matchStatus;
  });
});

const totalExpenses = computed(() =>
  expenses.value.reduce((sum, e) => sum + Number(e.total_amount || 0), 0)
);

const paidExpenses = computed(() =>
  expenses.value
    .filter(e => e.status === 'paid')
    .reduce((sum, e) => sum + Number(e.total_amount || 0), 0)
);

const pendingExpenses = computed(() =>
  expenses.value
    .filter(e => e.status === 'pending')
    .reduce((sum, e) => sum + Number(e.total_amount || 0), 0)
);

async function addExpenseCat() {
  const name = newCategoryName.value.trim();
  if (!name) return alert('Enter category name');

  try {
    const res = await fetch(`${link}/addExpenseCategory`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name, shopId, uid: userToken })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add category');

    categories.value.push({ id: data.id, name });
    selectedCategory.value = name;
    newCategoryName.value = '';
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function deleteExpenseCat(id) {
  if (!confirm('Delete this expense category?')) return;

  try {
    const res = await fetch(`${link}/deleteExpenseCategory`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ id, shopId, uid: userToken })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to delete category');

    categories.value = categories.value.filter(c => c.id !== id);
  } catch (err) {
    alert('Error deleting category: ' + err.message);
  }
}

async function addExpense() {
  if (!selectedCategory.value) return alert('Select a category');
  if (!description.value.trim()) return alert('Enter a description');
  if (!totalAmount.value || Number(totalAmount.value) <= 0) return alert('Enter valid total amount');

  try {
    const res = await fetch(`${link}/addExpense`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        category: selectedCategory.value,
        description: description.value.trim(),
        quantity: Number(quantity.value) || 1,
        unit: unitType.value,
        total_amount: Number(totalAmount.value),
        status: status.value,
        shopId,
        uid: userToken
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add expense');

    // Push the exact saved record (including backend-resolved created_by)
    expenses.value.unshift(data.expense);

    description.value = '';
    quantity.value = '';
    totalAmount.value = '';
    status.value = 'paid';
  } catch (err) {
    alert('Error: ' + err.message);
  }
}

async function toggleStatus(exp) {
  const newStatus = exp.status === 'paid' ? 'pending' : 'paid';

  try {
    const res = await fetch(`${link}/updateExpenseStatus`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        id: exp.id,
        status: newStatus,
        shopId,
        uid: userToken
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update status');

    exp.status = newStatus;
    exp.updated_by = data.updated_by;
  } catch (err) {
    alert('Error updating status: ' + err.message);
  }
}

async function deleteExpense(id) {
  if (!confirm('Delete this expense record?')) return;

  try {
    const res = await fetch(`${link}/deleteExpense`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ id, shopId, uid: userToken })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to delete expense');

    expenses.value = expenses.value.filter(e => e.id !== id);
  } catch (err) {
    alert('Error deleting: ' + err.message);
  }
}

function formatDate(dateStr) {
  if (!dateStr) return 'Today';
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? dateStr : d.toLocaleDateString();
}
</script>

<style scoped>
.cont {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px;
  font-family: system-ui, -apple-system, sans-serif;
}

.summary-bar {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}

.sum-card {
  background: #f8fafc;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
}

.paid-card {
  border-color: #86efac;
  background: #f0fdf4;
}

.pending-card {
  border-color: #fde047;
  background: #fefce8;
}

.sum-label {
  font-size: 0.75rem;
  color: #64748b;
  font-weight: 600;
}

.sum-val {
  font-size: 1.05rem;
  font-weight: 700;
  color: #0f172a;
}

.category-box,
.changes {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
  padding: 12px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
}

.unit-group {
  display: flex;
  flex: 1;
  min-width: 140px;
  gap: 4px;
}

.unit-select {
  max-width: 78px;
  min-width: 68px;
}

input,
select {
  padding: 9px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  flex: 1;
  min-width: 120px;
  font-size: 0.9rem;
}

button {
  padding: 9px 14px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: white;
  font-weight: 600;
  cursor: pointer;
}

button:hover {
  background: #1d4ed8;
}

.filter-row {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
}

.list {
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  max-height: 380px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cat-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 8px;
  border-bottom: 1px solid #e2e8f0;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #e0e7ff;
  color: #1e3a8a;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
}

.chip-del {
  background: transparent;
  color: #1e3a8a;
  padding: 0 4px;
  font-size: 1rem;
  line-height: 1;
}

.chip-del:hover {
  background: transparent;
  color: #dc2626;
}

.expense-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  padding: 10px 12px;
}

.exp-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.exp-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.exp-cat {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 600;
}

.exp-meta {
  font-size: 0.8rem;
  color: #64748b;
  display: flex;
  gap: 6px;
}

.exp-by-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.by-badge {
  font-size: 0.75rem;
  font-weight: 600;
  color: #334155;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  padding: 2px 8px;
  border-radius: 4px;
}

.by-updated {
  font-size: 0.74rem;
  color: #64748b;
  font-style: italic;
}

.exp-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

.exp-amount {
  font-weight: 700;
  font-size: 1rem;
  color: #0f172a;
}

.exp-actions {
  display: flex;
  gap: 6px;
}

.status-badge {
  padding: 4px 8px;
  font-size: 0.72rem;
  border-radius: 4px;
}

.is-paid {
  background: #16a34a;
}

.is-paid:hover {
  background: #15803d;
}

.is-pending {
  background: #d97706;
}

.is-pending:hover {
  background: #b45309;
}

.del-btn {
  padding: 4px 8px;
  font-size: 0.72rem;
  background: #dc2626;
}

.del-btn:hover {
  background: #b91c1c;
}

.empty-msg,
.loader-wrap {
  text-align: center;
  color: #64748b;
  padding: 20px 0;
}

@media (max-width: 600px) {
  .cont {
    padding: 12px;
  }
  .summary-bar {
    grid-template-columns: 1fr;
  }
  .category-box,
  .changes,
  .filter-row {
    flex-direction: column;
  }
  .expense-row {
    flex-direction: column;
    align-items: flex-start;
  }
  .exp-right {
    width: 100%;
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
    border-top: 1px solid #f1f5f9;
    padding-top: 8px;
  }
}
</style>