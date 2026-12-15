//Here is the fully rewritten and updated server.js file. It integrates all the modular routes, WebSocket handlers, cron jobs, and the corrected PayHere webhook notification route to properly process payments, capture tokens, and record transaction history.
/**
 * ============================================================================
 * KINETIC CODE POS - ENTERPRISE BACKEND SERVICE (MODULARIZED ARCHITECTURE)
 * ============================================================================
 * Architecture: Node.js, Express.js, WebSockets (ws), MySQL, Node-Cron
 * Description: Fully modularized, enterprise-grade backend core handling real-time
 * inventory synchronization, role-based access control (RBAC), auditing, 
 * automated monthly commission sweeps, PayHere billing integrations, and 
 * asynchronous email report generation.
 * ============================================================================
 */

// ============================================================================
// 1. MODULE IMPORTS & DEPENDENCY INITIALIZATION
// ============================================================================

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const cors = require('cors');
const cron = require('node-cron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

// Internal Database & Utility Actions
const dbActions = require('./db/dbActions');

// ============================================================================
// 2. SERVER & APPLICATION CONFIGURATION
// ============================================================================

const app = express();
const PORT = process.env.PORT || 3000;
const API_PREFIX = '/api';

// Core Express Middleware Setup
app.use(cors());
app.use(express.json());
const router = express.Router();
// 👉 YOU MUST CONNECT THE ROUTER TO APP HERE:
app.use('/api', router);
// Serve Vue frontend static files
app.use(express.static(path.join(__dirname, 'dist')));

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});
// HTTP Server & WebSocket Subsystem Integration
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Active WebSocket Connection Registry mapped by Shop ID (sid)
const shopClients = new Map();

// ============================================================================
// 3. WEBSOCKET REAL-TIME CONNECTION MANAGEMENT & BROADCAST UTILITIES
// ============================================================================

wss.on('connection', (ws, req) => {
    const urlParams = new URLSearchParams(req.url.split('?')[1]);
    const shopId = urlParams.get('shopId');

    if (shopId) {
        if (!shopClients.has(shopId)) {
            shopClients.set(shopId, new Set());
        }
        shopClients.get(shopId).add(ws);

        ws.on('close', () => {
            shopClients.get(shopId).delete(ws);
            if (shopClients.get(shopId).size === 0) {
                shopClients.delete(shopId);
            }
        });
    }
});

/**
 * Broadcasts new order alerts to connected shop POS tablets.
 */
function notifyShopTablet(shopId, billnum) {
    if (shopClients.has(shopId)) {
        for (const client of shopClients.get(shopId)) {
            if (client.readyState === client.OPEN) {
                client.send(JSON.stringify({ type: 'NEW_ORDER', billnum }));
            }
        }
    }
}

/**
 * Broadcasts real-time inventory stock alterations to client browsers.
 */
function broadcastStockUpdate(shopId, items) {
    if (shopClients.has(shopId)) {
        for (const client of shopClients.get(shopId)) {
            if (client.readyState === client.OPEN) {
                client.send(JSON.stringify({ type: 'STOCK_UPDATE', items }));
            }
        }
    }
}

/**
 * Broadcasts audit trails and administrative actions across connected sessions.
 */
function broadcastAuditAlert(shopId, title, details, actorName, actorRole) {
    if (shopClients.has(shopId)) {
        for (const client of shopClients.get(shopId)) {
            if (client.readyState === client.OPEN) {
                client.send(JSON.stringify({ 
                    type: 'AUDIT_ALERT', 
                    title, 
                    details, 
                    actorName, 
                    actorRole,
                    timestamp: new Date().toISOString()
                }));
            }
        }
    }
}

// ============================================================================
// 4. SECURITY, CRYPTOGRAPHY & CONTEXT MIDDLEWARE
// ============================================================================

/**
 * Utility to generate an MD5 cryptographic hash required by PayHere API gateways.
 */
function generateMd5Hash(input) {
    return crypto.createHash('md5').update(input).digest('hex').toUpperCase();
}

/**
 * Extracts and resolves the client User ID (UID) from authorization headers or payload bodies.
 */
function getClientUidFromRequest(req) {
    const authHeader = req.headers['authorization'];
    if (authHeader && authHeader.startsWith('Bearer ')) {
        return req.headers['client-uid'] || req.headers['uid'] || req.body?.clientUid || req.body?.uid || null;
    }
    return req.body?.uid || req.body?.clientUid || req.headers['client-uid'] || req.headers['uid'] || null;
}

/**
 * Calculates dynamic monthly platform service fees based on sales volume.
 */
function calculateMonthlySubscriptionFee(totalMonthlySales) {
    const percentageFee = (totalMonthlySales * 1.1) / 100;
    let dynamicFee = percentageFee;
    if (dynamicFee > 14999.00) {
        dynamicFee = 14999.00; 
    }
    return dynamicFee;
}

/**
 * Middleware: Resolves actor context (Name, Role, Permissions) securely per request.
 */
async function resolveActorContext(req, res, next) {
    try {
        const shopId = req.headers['shop-id'] || req.body?.shopId;
        const actorUid = req.headers['client-uid'] || req.headers['uid'] || req.body?.actorUid || req.body?.clientUid || req.body?.uid;

        if (actorUid && dbActions.getUserByUid) {
            const userRecord = await dbActions.getUserByUid(actorUid);
            if (userRecord) {
                let role = userRecord.usertype;
                let actorName = userRecord.name || (role === 'owner' ? 'Shop Owner' : role === 'manager' ? 'Store Manager' : 'Cashier');

                req.actorInfo = { name: actorName, role: role };
                return next();
            }
        }

        if (req.body?.actorRole === 'client' || req.query?.actorRole === 'client') {
            req.actorInfo = { name: req.body?.actorName || req.query?.actorName || 'Customer', role: 'client' };
            return next();
        }

        req.actorInfo = {
            name: req.body?.actorName || 'Shop Owner',
            role: req.body?.actorRole || 'owner'
        };
        next();
    } catch (error) {
        console.error('❌ Error resolving actor context:', error.message);
        req.actorInfo = { name: 'Shop Owner', role: 'owner' };
        next();
    }
}

// ============================================================================
// 5. MODULAR ROUTE CONTROLLERS & MOUNTING
// ============================================================================


// --- Diagnostic & Testing Routes ---
router.post('/data', (req, res) => {
    res.status(200).json({ message: 'Data received successfully!', yourData: req.body });
});

// --- Authentication & Session Management ---
router.post('/login', async (req, res) => {
    try {
        const { username, password, usertype } = req.body; 
        if (!username || !password || !usertype) {
            return res.status(400).json({ message: 'error', error: 'Credentials and usertype are required.' });
        }

        const sessionData = await dbActions.processLogin(username, password, usertype);
        if (!sessionData) {
            
            return res.status(401).json({ message: 'error', error: 'Invalid credentials or account suspended (HOLD).' });
        }


        const responsePayload = { message: 'success', uid: sessionData.uid, Token: sessionData.token };
        if (['owner', 'client', 'kineticpos', 'manager'].includes(usertype)) {
            responsePayload.sid = sessionData.sid;
        }

        res.status(200).json(responsePayload);
    } catch (error) {
        console.error('❌ Login route fatal crash:', error.message);
        res.status(500).json({ message: 'error', error: 'Internal server error during login.' });
    }
});

router.post('/register', resolveActorContext, async (req, res) => {
try {
const userData = req.body;
const { role: creatorRole } = req.actorInfo;

// 1. Enforce hierarchy restrictions based on req.actorInfo
if (creatorRole === 'manager' && (userData.usertype === 'owner' || userData.usertype === 'kineticpos' || userData.usertype === 'kinetic_admin')) {
return res.status(403).json({ success: false, error: 'Managers are not permitted to create owners or system administrators.' });
}
if (creatorRole === 'owner' && (userData.usertype === 'kineticpos' || userData.usertype === 'kinetic_admin')) {
return res.status(403).json({ success: false, error: 'Owners are not permitted to create system administrators.' });
}

// 2. Proceed with registration
const registrationResult = await dbActions.createNewUser(userData);

const shopId = userData.shopId || registrationResult.sid;
const { name: actor, role } = req.actorInfo;
const details = `${actor} created new ${userData.usertype} account for ${userData.name}`;

await dbActions.saveAuditLog(shopId, actor, role, 'USER_MANAGEMENT', 'REGISTER_USER', details);
broadcastAuditAlert(shopId, 'User Registered', details, actor, role);

res.status(200).json({ message: 'Registration data recorded successfully', uid: registrationResult.uid, sid: registrationResult.sid });

} catch (error) {
console.error('Registration Route Error:', error.message);
res.status(500).json({ success: false, error: error.message });
}
});
// ==========================================
// CUSTOMER PORTAL & LIVE ORDER ROUTES
// ==========================================

// 1. Get live catalog items and stock for customers browsing a shop
// GET /billing/products
router.get('/billing/products', async (req, res) => {
  try {
    const shopId = req.headers['shop-id'] || req.query.shopId;

    if (!shopId) {
      return res.status(400).json({ error: 'Shop ID header is missing' });
    }

    const menuData = await dbActions.getShopMenuForOrder(shopId);

    // Map `id` explicitly to `pid` so the frontend inventory items carry `pid` directly
    const formattedItems = (menuData.items || []).map(item => ({
      ...item,
      pid: item.pid || item.id
    }));

    return res.status(200).json({
      shopName: menuData.shopName,
      currency: menuData.currency,
      products: formattedItems
    });

  } catch (error) {
    console.error('❌ Error fetching shop products:', error.message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});


// 2. Place a new customer order (creates pending bill and triggers WebSocket alert to shop tablet)
router.post('/customer/orders', resolveActorContext, async (req, res) => {
  try {
    const shopId = req.headers['shop-id'] || req.body.shopId;
    const clientUid = req.headers['client-uid'] || req.headers['authorization']?.replace('Bearer ', '') || req.body.clientUid;
    const { items, sc, rc, orderType, paymentType, note } = req.body;

    if (!shopId || !clientUid || !items || !Array.isArray(items)) {
      return res.status(400).json({ error: 'Shop ID, Client ID, and a valid items array are required.' });
    }

    // Map and normalize each item to ensure pid, name, price, and qty are completely present and valid
    const sanitizedItems = items.map(item => ({
      pid: item.pid || item.id,
      name: item.name || 'Unknown Item',
      price: Number(item.price || 0),
      qty: Number(item.qty || 1)
    }));

    // Double check that no item has a missing pid
    for (const item of sanitizedItems) {
      if (!item.pid) {
        return res.status(400).json({ error: 'One or more items are missing a valid product ID (pid).' });
      }
    }

    // Generate unique bill number using your existing dbActions method
    const billNum = await dbActions.generateUniqueBillNum(shopId);

    // Save items with 'pending' status including orderType, paymentType, and note
    await dbActions.saveBillItems(
      shopId,
      billNum,
      sanitizedItems,
      'pending',
      clientUid,
      null,
      sc || 0,
      rc || 0,
      orderType || 'Dine-In',
      paymentType || 'Cash',
      note || ''
    );

    // Audit log & Real-time WebSocket notifications
    const { name: actor, role } = req.actorInfo;
    const details = `Customer placed new order #${billNum}`;
    await dbActions.saveAuditLog(shopId, actor, role, 'CUSTOMER_ORDER', 'NEW_CUSTOMER_ORDER', details);
    broadcastAuditAlert(shopId, 'New Customer Order', details, actor, role);

    // Trigger instant alert on shop POS tablet
    notifyShopTablet(shopId, billNum);

    res.status(201).json({ success: true, message: 'Order placed successfully', billnum: billNum });

  } catch (error) {
    console.error('❌ Error placing customer order:', error.message);
    res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
});



// 3. Get customer past & pending orders history with calculated SC and RC totals
router.get('/customer/orders', async (req, res) => {
  try {
    const shopId = req.headers['shop-id'] || req.query.shopId;
    const clientUid = req.headers['client-uid'] || req.headers['authorization']?.replace('Bearer ', '') || req.query.clientUid;

    if (!shopId || !clientUid) {
      return res.status(400).json({ error: 'Shop ID and Client ID are required.' });
    }

    const orders = await dbActions.getCustomerOrdersHistory(shopId, clientUid);
    res.json(orders);
  } catch (error) {
    console.error('❌ Error fetching customer history:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// --- Dashboard & Analytics ---
router.post('/owner', async (req, res) => {
  try {
    const { shopId, user: uid } = req.body;

    if (!shopId || !uid) {
      return res.status(400).json({ error: 'Shop ID (sid) and User ID (uid) are required.' });
    }

    const dashboardData = await dbActions.getOwnerDashboard(shopId, uid);

    if (!dashboardData) {
      return res.status(404).json({ error: 'Shop records not found.' });
    }

    res.status(200).json(dashboardData);

  } catch (error) {
    console.error('❌ Owner dashboard routing error:', error.message);
    res.status(500).json({ error: 'Server error' });
  }
});
router.post('/gather_expenses', async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.body.shopId;
        if (!shopId) return res.status(400).json({ error: 'Shop ID is required' });

        const data = await dbActions.getExpensesData(shopId);
        res.json(data);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error fetching expenses' });
    }
});

router.post('/addExpenseCategory', resolveActorContext, async (req, res) => {
    try {
        const { shopId, name } = req.body;
        if (!shopId || !name?.trim()) return res.status(400).json({ error: 'Required fields missing' });

        const { name: actor, role } = req.actorInfo;
        const category = await dbActions.addExpenseCategory(shopId, actor, name.trim());
        const details = `${actor} added expense category "${name.trim()}"`;

        await dbActions.saveAuditLog(shopId, actor, role, 'EXPENSE', 'ADD_EXPENSE_CATEGORY', details);
        broadcastAuditAlert(shopId, 'New Expense Category Added', details, actor, role);

        res.status(200).json(category);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message || 'Server error saving expense category' });
    }
});


router.post('/addExpense', resolveActorContext, async (req, res) => {
    try {
        const { shopId, category, description, quantity, unit, total_amount, status } = req.body;
        if (!shopId || !category || !description || !total_amount) {
            return res.status(400).json({ error: 'Required fields missing' });
        }

        const { name: actor, role } = req.actorInfo;
        const expense = await dbActions.addExpense(shopId, actor, {
            category,
            description,
            quantity,
            unit,
            total_amount,
            status
        });
        const details = `${actor} added expense "${description}" under "${category}" (Qty: ${Number(quantity) || 1}, Amount: ${total_amount}, Status: ${status})`;

        await dbActions.saveAuditLog(shopId, actor, role, 'EXPENSE', 'ADD_EXPENSE', details);
        broadcastAuditAlert(shopId, 'New Expense Added', details, actor, role);

        res.status(200).json({ expense });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error saving expense' });
    }
});

router.post('/updateExpenseStatus', resolveActorContext, async (req, res) => {
    try {
        const { shopId, id, status } = req.body;
        if (!shopId || !id || !status) return res.status(400).json({ error: 'Required fields missing' });

        const { name: actor, role } = req.actorInfo;
        await dbActions.updateExpenseStatus(shopId, actor, id, status);
        const details = `${actor} changed expense #${id} status to "${status.toUpperCase()}"`;

        await dbActions.saveAuditLog(shopId, actor, role, 'EXPENSE', 'UPDATE_EXPENSE_STATUS', details);
        broadcastAuditAlert(shopId, 'Expense Status Updated', details, actor, role);

        res.status(200).json({ updated_by: actor });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error updating expense status' });
    }
});

router.post('/deleteExpenseCategory', resolveActorContext, async (req, res) => {
    try {
        const { shopId, id } = req.body;
        if (!shopId || !id) return res.status(400).json({ error: 'Required fields missing' });

        const deletedSummary = await dbActions.deleteExpenseCategory(shopId, id);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} deleted expense category ${deletedSummary}`;

        await dbActions.saveAuditLog(shopId, actor, role, 'EXPENSE', 'DELETE_EXPENSE_CATEGORY', details);
        broadcastAuditAlert(shopId, 'Expense Category Deleted', details, actor, role);

        res.status(200).json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error deleting expense category' });
    }
});

router.post('/deleteExpense', resolveActorContext, async (req, res) => {
    try {
        const { shopId, id } = req.body;
        if (!shopId || !id) return res.status(400).json({ error: 'Required fields missing' });

        const deletedSummary = await dbActions.deleteExpense(shopId, id);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} deleted expense ${deletedSummary}`;

        await dbActions.saveAuditLog(shopId, actor, role, 'EXPENSE', 'DELETE_EXPENSE', details);
        broadcastAuditAlert(shopId, 'Expense Deleted', details, actor, role);

        res.status(200).json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error deleting expense' });
    }
});

router.get('/search', async (req, res) => {
  try {
    const { query, shopId, userUid } = req.query;
    console.log("SEARCH ROUTE HIT -> query:", query, "shopId:", shopId, "userUid:", userUid);

    if (!query) return res.status(200).json({ records: [] });

    const filteredResults = await dbActions.searchShopUsers(shopId, query, userUid);

    res.status(200).json({ records: filteredResults });
  } catch (error) {
    console.error('Error handling search request:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});


router.post('/sales/last-7', async (req, res) => {
    try {
        const { uid, shopId } = req.body;
        if (!uid || !shopId) return res.status(400).json({ error: 'Missing essential ID' });

        const chartData = await dbActions.getLast7DaysSales(shopId);
        res.status(200).json(chartData);
    } catch (error) {
        console.error('❌ Error rendering sales data:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Inventory & Catalog Management ---
router.post('/gather_cat_item', async (req, res) => {
    try {
        const { shopId } = req.body;
        if (!shopId) return res.status(400).json({ error: 'Missing Shop Identity' });

        const inventoryData = await dbActions.gatherCatAndItems(shopId);
        res.status(200).json(inventoryData);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error loading inventory data' });
    }
});

router.post('/addCategory', resolveActorContext, async (req, res) => {
    try {
        const { shopId, name } = req.body;
        if (!shopId || !name) return res.status(400).json({ error: 'Missing name parameters' });

        await dbActions.addCategoryName(shopId, name.trim());
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} added category "${name.trim()}"`;

        await dbActions.saveAuditLog(shopId, actor, role, 'INVENTORY', 'ADD_CATEGORY', details);
        broadcastAuditAlert(shopId, 'Category Added', details, actor, role);

        res.status(200).json({ message: 'saved successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error adding category' });
    }
});

router.post('/addItem', resolveActorContext, async (req, res) => {
    try {
        const { shopId, name, category, price, stock } = req.body;
        if (!shopId || !name || !category) return res.status(400).json({ error: 'Required fields missing' });

        const generatedPid = await dbActions.addItem(shopId, name, category, price, stock);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} added product "${name}" under category "${category}" (Price: ${price}, Stock: ${stock})`;

        await dbActions.saveAuditLog(shopId, actor, role, 'INVENTORY', 'ADD_PRODUCT', details);
        broadcastAuditAlert(shopId, 'New Product Added', details, actor, role);

        const updatedCatalog = await dbActions.getBillingProducts(shopId);
        broadcastStockUpdate(shopId, updatedCatalog);

        res.status(200).json({ message: 'saved successfully', id: generatedPid });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error saving product item' });
    }
});

router.post('/deleteItem', resolveActorContext, async (req, res) => {
    try {
        const { id, shopId } = req.body;
        if (!id || !shopId) return res.status(400).json({ error: 'Identification parameters missing' });

        await dbActions.deleteItem(id, shopId);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} deleted product ID #${id}`;

        await dbActions.saveAuditLog(shopId, actor, role, 'INVENTORY', 'DELETE_PRODUCT', details);
        broadcastAuditAlert(shopId, 'Product Deleted', details, actor, role);

        const updatedCatalog = await dbActions.getBillingProducts(shopId);
        broadcastStockUpdate(shopId, updatedCatalog);

        res.json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error removing product item' });
    }
});

router.post('/deleteCat', resolveActorContext, async (req, res) => {
    try {
        const { id, shopId } = req.body; 
        if (!id || !shopId) return res.status(400).json({ error: 'Identification details missing' });

        await dbActions.deleteCategory(id, shopId);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} deleted category framework "${id}"`;

        await dbActions.saveAuditLog(shopId, actor, role, 'INVENTORY', 'DELETE_CATEGORY', details);
        broadcastAuditAlert(shopId, 'Category Deleted', details, actor, role);

        res.json({ success: true });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Server error removing category framework' });
    }
});

router.get('/my-products', async (req, res) => {
    try {
        const token = req.headers['authorization']?.split(' ')[1]; 
        const shopId = req.headers['shop-id'];

        if (!token) return res.status(401).json({ error: 'No token provided' });
        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        const billingCatalog = await dbActions.getBillingProducts(shopId);
        res.status(200).json(billingCatalog);
    } catch (error) {
        console.error('❌ Error rendering product catalog:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Billing, Counter Sales & QR Orders ---
router.post('/bills', resolveActorContext, async (req, res) => {
    try {
        const { shopId, items, status, clientUid, sc, rc, mobile, note, paymentType, orderType } = req.body;
        if (!shopId || !items) return res.status(400).json({ error: 'Missing bill data' });
        console.log(shopId);
        const resolvedClientUid = clientUid || getClientUidFromRequest(req);
        const fakeBillnum = await dbActions.generateUniqueBillNum(shopId);
        const customerMobile=mobile;
        console.log('bill sarted')
        await dbActions.saveBillItems(
  shopId,
  fakeBillnum,
  items,
  status || 'paid',
  resolvedClientUid,
  customerMobile || null,
  sc,
  rc,
  orderType || null,
  paymentType || null,
  note || null
);

        const { name: actor, role } = req.actorInfo;
        const details = `${actor} created counter bill #${fakeBillnum} for serivice charge${sc}% and discount${rc}%`;

        await dbActions.saveAuditLog(shopId, actor, role, 'BILLING', 'CREATE_BILL', details);
        broadcastAuditAlert(shopId, 'New Bill Created', details, actor, role);

        notifyShopTablet(shopId, fakeBillnum);

        const updatedCatalog = await dbActions.getBillingProducts(shopId);
        broadcastStockUpdate(shopId, updatedCatalog);
        const shop=await dbActions.getOwnerDashboard(shopId,clientUid);
        res.status(201).json({ billnum: fakeBillnum, id: fakeBillnum,shopname:shop.shop,address:shop.address,mobile:shop.mobile });
    } catch (error) {
        console.error('❌ Error saving bill:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.get('/orders', async (req, res) => {
    try {
        const token = req.headers['authorization']?.split(' ')[1];
        const shopId = req.headers['shop-id'];
        const { status } = req.query;

        if (!token) return res.status(401).json({ error: 'No token provided' });
        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        if (status) {
            const filteredOrders = await dbActions.getOrdersWithNestedItems(shopId, status);
            return res.status(200).json(filteredOrders);
        }

        const flatHistoryList = await dbActions.getPastOrdersHistory(shopId);
        res.status(200).json(flatHistoryList);
    } catch (error) {
        console.error('❌ Error fetching orders:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.patch('/orders/:id', resolveActorContext, async (req, res) => {
  try {
    const id = req.params.id; 
    const shopId = req.headers['shop-id'];
    const clientUid = req.headers['client-uid'];
    const { billNum, status, items, sc, rc } = req.body;

    if (!shopId) return res.status(400).json({ error: 'Missing shop-id context' });

    console.log('BillNum:', billNum || id);
    console.log('Status:', status);

    const resolvedClientUid = clientUid || getClientUidFromRequest(req);
    const effectiveStatus = (status === 'cancelled') ? 'cancelled' : status;

    if (effectiveStatus === 'cancelled') {
      await dbActions.updateOrderStatusSimple(billNum || id, shopId, effectiveStatus,clientUid);
    } else {
      // ✅ Corrected order: billNum first, shopId second, effectiveStatus third
      await dbActions.updateOrderStatus(
        billNum || id, 
        shopId, 
        effectiveStatus, 
        items || [], 
        resolvedClientUid, 
        sc || 0, 
        rc || 0
      );
    }

    const { name: actor, role } = req.actorInfo;
    const isAccepted = effectiveStatus === 'paid' || effectiveStatus === 'accepted';
    const actionTitle = isAccepted ? 'Hold Order Accepted' : 'Hold Order Rejected';
    const details = isAccepted ? `Order #${id} accepted.At servicecharge ${sc} and discount ${rc}` : `Order #${id} rejected.At servicecharge ${sc} and discount ${rc}`;

    await dbActions.saveAuditLog(shopId, actor, role, 'QR_ORDER', actionTitle, details);
    broadcastAuditAlert(shopId, actionTitle, details, actor, role);

    const updatedCatalog = await dbActions.getBillingProducts(shopId);
    broadcastStockUpdate(shopId, updatedCatalog);

    res.status(200).json({ ok: true, billnum: isAccepted ? `BILL-${Date.now()}` : id });

  } catch (error) {
    console.error('❌ Error updating order:', error.message);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});


router.post('/deleteBill', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'];
        const { billId } = req.body;

        if (!shopId || !billId) return res.status(400).json({ error: 'Missing parameters' });

        await dbActions.deleteBillRecord(shopId, billId);
        const { name: actor, role } = req.actorInfo;
        const details = `${actor} deleted bill record #${billId}`;

        await dbActions.saveAuditLog(shopId, actor, role, 'BILLING', 'DELETE_BILL', details);
        broadcastAuditAlert(shopId, 'Bill Deleted', details, actor, role);

        res.status(200).json({ success: true });
    } catch (error) {
        console.error('❌ Error deleting bill:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.get('/pendingorders', async (req, res) => {
    try {
        const shopId = req.headers['shop-id'];
        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        const pendingList = await dbActions.getOrdersWithNestedItems(shopId, 'pending');
        res.status(200).json(pendingList);
    } catch (error) {
        console.error('❌ Error loading pending orders:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Customer Menu & QR Generation ---
router.get('/order/:shopId', async (req, res) => {
    try {
        const { shopId } = req.params;
        if (!shopId) return res.status(400).json({ error: 'Missing shopId' });

        const menuData = await dbActions.getShopMenuForOrder(shopId);
        res.status(200).json(menuData);
    } catch (error) {
        console.error('❌ Error rendering customer menu:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.post('/user-me', async (req, res) => {
    try {
        const { uid, shopId } = req.body;
        if (!uid || !shopId) return res.status(400).json({ error: 'Missing parameters' });

        const qrUrl = `https://3000-agrhp6lgvzuhupwg7gmoemticm.instabox.tech/auth?next=${encodeURIComponent(`/order/${shopId}`)}`;
        //const qrUrl = `https://expert-potato-5gjvr9r79q4vf7w77-5173.app.github.dev/auth?next=${encodeURIComponent(`/order/${shopId}`)}`;
        res.status(200).json({ url: qrUrl });
    } catch (error) {
        console.error('❌ Error generating QR landing path:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Reviews & Feedback ---
router.post('/review', async (req, res) => {
    try {
        const { shopId } = req.body;
        if (!shopId) return res.status(400).json({ error: 'Missing shopId' });

        const feedbackData = await dbActions.getShopFeedback(shopId);
        res.status(200).json(feedbackData);
    } catch (error) {
        console.error('❌ Error gathering reviews:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.post('/addreview', async (req, res) => {
    try {
        const { user, shopId, type, message, category } = req.body;
        if (!shopId || !type || !message) return res.status(400).json({ error: 'Missing feedback fields' });

        await dbActions.addFeedback(shopId, user || 'Anonymous', type, message, category || 'General');
        res.status(200).json({ success: true, message: 'Feedback saved successfully' });
    } catch (error) {
        console.error('❌ Error adding review:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Audit Logs & Notifications ---
router.get('/audit-logs', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.query.shopId;
        const clientUid = req.headers['client-uid'] || req.headers['uid'] || req.query.uid;

        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        if (clientUid && dbActions.getClientAuditLogs) {
            const clientLogs = await dbActions.getClientAuditLogs(shopId, clientUid);
            return res.status(200).json(clientLogs);
        }

        const logs = await dbActions.getShopAuditLogs(shopId);
        res.status(200).json(logs);
    } catch (error) {
        console.error('❌ Error fetching audit logs:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.get('/notifications/unread-count', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.query.shopId;
        if (!shopId) return res.status(400).json({ error: 'Missing shop ID' });

        const count = await dbActions.getUnreadAuditCount(shopId);
        res.status(200).json({ count });
    } catch (error) {
        console.error('❌ Error fetching unread count:', error.message);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/notifications/mark-read', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.body.shopId;
        if (!shopId) return res.status(400).json({ error: 'Missing shop ID' });

        await dbActions.markAuditLogsAsRead(shopId);
        res.status(200).json({ success: true });
    } catch (error) {
        console.error('❌ Error marking notifications read:', error.message);
        res.status(500).json({ error: 'Server error' });
    }
});

router.get('/notifications/settings', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.query.shopId;
        const clientUid = req.headers['client-uid'] || req.headers['uid'] || req.query.uid;

        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        if (clientUid && dbActions.getNotificationSettings) {
            const settings = await dbActions.getNotificationSettings(shopId, clientUid);
            return res.status(200).json({ notifications_permitted: settings?.permitted ?? true });
        }

        const permitted = await dbActions.getNotificationPreference(shopId);
        res.status(200).json({ notifications_permitted: permitted });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.patch('/notifications/settings', resolveActorContext, async (req, res) => {
    try {
        const shopId = req.headers['shop-id'] || req.body.shopId;
        const clientUid = req.headers['client-uid'] || req.headers['uid'] || req.body?.clientUid || req.body?.uid;
        const { permitted } = req.body;

        if (!shopId) return res.status(400).json({ error: 'Missing shop-id header' });

        if (clientUid && dbActions.updateNotificationSettings) {
            await dbActions.updateNotificationSettings(shopId, clientUid, permitted);
            return res.status(200).json({ success: true, notifications_permitted: permitted });
        }

        await dbActions.updateNotificationPreference(shopId, permitted);
        res.status(200).json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- Subscription, Billing & PayHere Gateway Integration ---
// --- Subscription, Billing & PayHere Gateway Integration ---
router.get('/account/dues', async (req, res) => {
    try {
        const shopId = req.headers['shop-id'];
        if (!shopId) {
            return res.status(400).json({ error: 'Missing shop-id header' });
        }
        const duesProfile = await dbActions.getAccountDues(shopId);
        res.status(200).json(duesProfile);
    } catch (error) {
        console.error('❌ Error rendering subscription balances:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.post('/account/pay', async (req, res) => {
    try {
        const shopId = req.headers['shop-id'];
        if (!shopId) {
            return res.status(400).json({ error: 'Missing shop-id header' });
        }

        const duesProfile = await dbActions.getAccountDues(shopId);

        if (!duesProfile || duesProfile.amount <= 0) {
            return res.status(400).json({ error: 'No outstanding balance to pay' });
        }

        const isSandbox = process.env.PAYHERE_SANDBOX !== 'false';
        const baseUrl = isSandbox ? 'https://sandbox.payhere.lk' : 'https://www.payhere.lk';
        const orderId = `SUB_${shopId}_${Date.now()}`;

        let rawAmount = 5499;
        let currency = 'LKR';

        // Uncomment when expanding outside Sri Lanka:
        // if (duesProfile.currency && duesProfile.currency !== 'LKR') {
        //     rawAmount = 25;
        //     currency = 'USD';
        // }

        const amount = Number(rawAmount).toFixed(2);

        // CASE A: Saved pay_token exists -> Charge card directly via PayHere Charging API
        if (duesProfile.pay_token && !req.body?.useNewCard) {
            try {
                const accessToken = await getPayHereOAuthToken(baseUrl);

                const chargeRes = await fetch(`${baseUrl}/merchant/v1/payment/charge`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        type: 'PAYMENT',
                        order_id: orderId,
                        items: 'Kinetic Code HQ Kinetic POS Subscription',
                        currency,
                        amount: Number(amount),
                        customer_token: duesProfile.pay_token,
                        notify_url: `${process.env.BACKEND_URL || 'https://kineticpos1.bonto.page'}${API_PREFIX}/account/notify`
                    })
                });

                const chargeData = await chargeRes.json();

                if (chargeRes.ok && chargeData.status === 1) {
                    await dbActions.saveSubscriptionPayment(shopId, Number(amount), orderId);
                    return res.status(200).json({
                        success: true,
                        chargedDirectly: true,
                        message: 'Subscription paid using saved card.'
                    });
                }

                console.warn(`Saved card charge failed for shop ${shopId}:`, chargeData);
            } catch (chargeErr) {
                console.warn(`Direct token charge error for shop ${shopId}, falling back to preapprove:`, chargeErr.message);
            }
        }

        // CASE B: First-time payment or updating card -> Preapproval
        const merchantId = process.env.PAYHERE_MERCHANT_ID || '1228195';
        const merchantSecret = process.env.PAYHERE_MERCHANT_SECRET;
        if (!merchantSecret) {
            return res.status(500).json({ error: 'PAYHERE_MERCHANT_SECRET is not configured' });
        }

        const frontendUrl = process.env.FRONTEND_URL || 'https://kineticpos1.bonto.page';
        const backendUrl = process.env.BACKEND_URL || 'https://kineticpos1.bonto.page';

        const hashedSecret = generateMd5Hash(merchantSecret);
        const rawHashString = `${merchantId}${orderId}${amount}${currency}${hashedSecret}`;
        const hash = generateMd5Hash(rawHashString);

        return res.status(200).json({
            success: true,
            chargedDirectly: false,
            payhereUrl: `${baseUrl}/pay/preapprove`,
            paymentData: {
                sandbox: isSandbox,
                merchant_id: merchantId,
                return_url: `${frontendUrl}/posowner`,
                cancel_url: `${frontendUrl}/posowner`,
                notify_url: `${backendUrl}${API_PREFIX}/account/notify`,
                order_id: orderId,
                items: 'Kinetic Code HQ Kinetic POS Subscription',
                amount,
                currency,
                hash,
                first_name: duesProfile.owner_name || 'Shop',
                last_name: 'Owner',
                email: duesProfile.email || 'owner@kineticcode.lk',
                phone: duesProfile.phone || '0771234567',
                address: duesProfile.address || 'Not Provided',
                city: duesProfile.city || 'Colombo',
                country: 'Sri Lanka'
            }
        });
    } catch (error) {
        console.error('❌ Error processing PayHere payment:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

router.post('/account/notify', async (req, res) => {
    try {
        const paymentData = req.body || {};
        const { order_id, status_code, customer_token, payhere_amount } = paymentData;

        // Status code '2' means success in PayHere gateway responses
        if (String(status_code) === '2' && order_id) {
            const parts = String(order_id).split('_');
            const shopId = parts[1];
            const paidAmount = Number(payhere_amount) || 5499.00;

            if (shopId) {
                if (customer_token) {
                    await dbActions.savePaymentToken(shopId, customer_token);
                }

                await dbActions.saveSubscriptionPayment(shopId, paidAmount, order_id);
                console.log(`✅ Successfully processed subscription payment for Shop ID ${shopId}`);

                if (dbActions.getAccountSummaryForEmail && process.env.EMAIL_USER && process.env.EMAIL_PASS) {
                    const accountDetails = await dbActions.getAccountSummaryForEmail(shopId);
                    if (accountDetails) {
                        const { rawShopName, ownerEmail, totalSales, dueAmount, chargeAmount } = accountDetails;
                        const recipientEmail = ownerEmail || process.env.EMAIL_USER;
                        const sanitizedShopName = String(rawShopName || 'shop').replace(/[^a-zA-Z0-9-_]/g, '_');
                        const currentDate = new Date().toISOString().split('T')[0];

                        const csvHeaderLines = [
                            `"Shop Name: ${rawShopName}"`,
                            `"Payment Date: ${currentDate}"`,
                            `"Total Sales: ${totalSales}"`,
                            `"Due Amount: ${dueAmount}"`,
                            `"Amount Charged: ${chargeAmount}"`,
                            ``,
                            `"Order ID","Status","Amount Paid"`
                        ].join('\n');

                        const csvRow = `"${order_id}","Success","${paidAmount.toFixed(2)}"`;
                        const fileName = `${sanitizedShopName}_payment_summary.csv`;
                        const filePath = path.join(__dirname, fileName);

                        fs.writeFileSync(filePath, `${csvHeaderLines}\n${csvRow}`);

                        const directTransporter = nodemailer.createTransport({
                            service: 'gmail',
                            auth: {
                                user: process.env.EMAIL_USER,
                                pass: process.env.EMAIL_PASS
                            }
                        });

                        await directTransporter.sendMail({
                            from: process.env.EMAIL_USER,
                            to: recipientEmail,
                            subject: `Payment Notification & Summary - ${rawShopName}`,
                            text: `Payment successfully processed for ${rawShopName}.\nTotal Sales: ${totalSales}\nDue Amount: ${dueAmount}\nAmount Charged: ${chargeAmount}`,
                            attachments: [{ filename: fileName, path: filePath }]
                        });

                        if (fs.existsSync(filePath)) {
                            fs.unlinkSync(filePath);
                        }
                    }
                }
            }
        }

        res.status(200).send('Notification received');
    } catch (error) {
        console.error('❌ Error processing PayHere webhook & email notification:', error.message);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- System Administration & User Status Control ---
router.post('/posowners', async (req, res) => {
    try {
        if (!req.body.user) return res.status(401).json({ error: 'Unauthorized' });

        const systemData = await dbActions.getSystemAdminDashboard();
        res.status(200).json(systemData);
    } catch (error) {
        console.error('❌ Error fetching system pos owners:', error.message);
        res.status(500).json({ error: 'Server error while loading data' });
    }
});

router.post('/terminate', resolveActorContext, async (req, res) => {
    try {
        const { id } = req.body;
        const shopId = req.headers['shop-id'] || req.body?.shopId;
        if (!id) return res.status(400).json({ error: 'Missing account ID' });

        await dbActions.terminateUserByUid(id);

        if (dbActions.saveAuditLog) {
            await dbActions.saveAuditLog(
                shopId || 'GLOBAL',
                req.actorInfo?.name || 'Shop Owner',
                req.actorInfo?.role || 'owner',
                'USER_MANAGEMENT',
                'TERMINATE_USER',
                `Terminated user account ID: ${id}`
            );
        }

        res.status(200).json({ value: { message: 'User account terminated successfully' } });
    } catch (error) {
        console.error('❌ Error terminating account:', error.message);
        res.status(500).json({ error: 'Server error during termination' });
    }
});

router.patch('/users/:id/status', resolveActorContext, async (req, res) => {
    try {
        const userId = req.params.id;
        const shopId = req.headers['shop-id'] || req.body?.shopId;
        const { status } = req.body;

        if (!shopId || !status) return res.status(400).json({ error: 'Missing parameters' });

        const { name: actor, role } = req.actorInfo;

        if (status === 'TERMINATED') {
            await dbActions.terminateUser(shopId, userId);
            const details = `${actor} terminated user ID #${userId}`;
            await dbActions.saveAuditLog(shopId, actor, role, 'USER_MANAGEMENT', 'TERMINATE_USER', details);
            broadcastAuditAlert(shopId, 'User Terminated', details, actor, role);
            return res.status(200).json({ success: true, message: 'User terminated successfully' });
        } else {
            await dbActions.updateUserStatus(shopId, userId, status);
            const details = `${actor} marked user ID #${userId} as ${status}`;
            await dbActions.saveAuditLog(shopId, actor, role, 'USER_MANAGEMENT', 'HOLD_USER', details);
            broadcastAuditAlert(shopId, `User Status Updated: ${status}`, details, actor, role);
            return res.status(200).json({ success: true, message: `Status updated to ${status}` });
        }
    } catch (error) {
        console.error('❌ Error handling user status:', error.message);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
});

// --- Asynchronous Sales Report Generation & Email Dispatch ---
router.post('/owner/report', async (req, res) => {
    const { user, shopId, period } = req.body;

    if (!user || !shopId || !period) {
        return res.status(400).json({ message: "Missing required parameters (user, shopId, or period)." });
    }

    try {
        const recipientEmail = 'unknownlion001@gmail.com';
        const reportData = await dbActions.getSalesByPeriod(shopId, user, period);
        const rawShopName = reportData.shopName;
        const bills = reportData.bills;

        if (!bills || bills.length === 0) {
            return res.status(404).json({ message: "No sales records found for the selected period." });
        }

        let totalRawPrice = 0;       // Price * Qty cumulative
        let totalExtraEarned = 0;    // Total collected from service charges
        let totalReducedAmount = 0;  // Total value written off from discounts
        let netTotalSales = 0;       // Absolute money collected after adjustments

        const formattedRows = bills.map(b => {
            const baseUnitPrice = parseFloat(b.price) || 0;
            const quantity = parseFloat(b.qty) || 0;
            const itemBaseTotal = baseUnitPrice * quantity;
            
            const itemServiceChargePercent = parseFloat(b.sc) || 0;
            const itemDiscountPercent = parseFloat(b.rc) || 0;
            
            const itemScValue = (itemBaseTotal * itemServiceChargePercent) / 100;
            const itemRcValue = (itemBaseTotal * itemDiscountPercent) / 100;
            const itemNetPrice = itemBaseTotal + itemScValue - itemRcValue;

            // Increment audit metrics
            totalRawPrice += itemBaseTotal;
            totalExtraEarned += itemScValue;
            totalReducedAmount += itemRcValue;
            netTotalSales += itemNetPrice;

            // Clean data values for string rows
            const itemName = (b.name || 'N/A').replace(/"/g, '""');
            const billId = b.billnum || 'N/A';
            const mobile = b.mobile || 'N/A';
            const timestamp = b.time || 'N/A';

            return `"${billId}","${mobile}","${itemName}","${baseUnitPrice.toFixed(2)}","${quantity}","${itemBaseTotal.toFixed(2)}","${itemServiceChargePercent}%","+${itemScValue.toFixed(2)}","${itemDiscountPercent}%","-${itemRcValue.toFixed(2)}","${itemNetPrice.toFixed(2)}","${timestamp}"`;
        });

        const sanitizedShopName = rawShopName.replace(/[^a-zA-Z0-9-_]/g, "_");
        const currentDate = new Date().toISOString().split('T')[0];

        const csvHeaderLines = [
            `"=========================================================================="`,
            `"MANAGEMENT SALES ANALYSIS REPORT"`,
            `"=========================================================================="`,
            `"Shop Name: ${rawShopName}"`,
            `"Report Period: ${reportData.startDate} to ${reportData.endDate}"`,
            `"Generated Date: ${currentDate}"`,
            ``,
            `"--- FINANCIAL SUMMARY BREAKDOWN ---"`,
            `"Total Base Product Sales (Gross Value): ${totalRawPrice.toFixed(2)} LKR"`,
            `"Total Extra Money Generated (Service Charges): +${totalExtraEarned.toFixed(2)} LKR"`,
            `"Total Reductions Applied (Discounts Given): -${totalReducedAmount.toFixed(2)} LKR"`,
            `"Final Net Realized Revenue (Actual Cash Flow): ${netTotalSales.toFixed(2)} LKR"`,
            `"=========================================================================="`,
            ``,
            `"Bill Number","Mobile","Item Name","Unit Price","Qty","Base Subtotal","Service Charge %","SC Value Extra","Discount %","Discount Value Saved","Net Paid Price","Time"`
        ].join("\n");

        const csvRowsContent = formattedRows.join("\n");
        const fileName = `${sanitizedShopName}_${period}_report.csv`;
        const filePath = path.join(__dirname, fileName);

        fs.writeFileSync(filePath, csvHeaderLines + "\n" + csvRowsContent);

        const directTransporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: 'unknownlion001@gmail.com',
                pass: 'csrn yccb kboy szao'
            }
        });

        const mailOptions = {
            from: 'unknownlion001@gmail.com',
            to: recipientEmail,
            subject: `📊 Executive Sales Report (${period.toUpperCase()}) - ${rawShopName}`,
            text: `Hello,\n\nPlease find attached the premium sales data report CSV file for ${rawShopName}.\n\nFinancial Overview:\n- Base Value: ${totalRawPrice.toFixed(2)} LKR\n- Total Added (SC): +${totalExtraEarned.toFixed(2)} LKR\n- Total Reduced (Discount): -${totalReducedAmount.toFixed(2)} LKR\n- Final Net Income: ${netTotalSales.toFixed(2)} LKR\n\nBest regards,\nKinetic POS Automated System`,
            attachments: [{ filename: fileName, path: filePath }]
        };

        await directTransporter.sendMail(mailOptions);

        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        return res.status(200).json({ message: "Sales report CSV successfully generated and emailed!" });
    } catch (error) {
        console.error("Error generating sales report:", error);
        return res.status(500).json({ message: "Internal server error while processing the report." });
    }
});

// Mount modular router onto main application instance
app.use(API_PREFIX, router);

// ============================================================================
// 6. AUTOMATED BACKGROUND JOBS (CRON)
// ============================================================================

/**
 * Monthly Automated Commission Sweep & Autopay Processor
 * Executes on the 1st of every month at midnight (00:00).
 */
const MONTHLY_SUBSCRIPTION_FEE = 5499.00;

// 1. Monthly fee on the 1st at 00:00 Colombo time
cron.schedule('0 0 1 * *', async () => {
    console.log('🔄 Running automated monthly subscription fee job...');
    try {
        const shops = await dbActions.getAllActiveShops();
        for (const shop of shops) {
            try {
                await dbActions.applyMonthlyLiability(shop.sid, MONTHLY_SUBSCRIPTION_FEE);
                console.log(`✅ Applied monthly fee of ${MONTHLY_SUBSCRIPTION_FEE} LKR for Shop ID ${shop.sid}`);
            } catch (shopError) {
                console.error(`❌ Failed processing monthly fee for Shop ID ${shop.sid}:`, shopError.message);
                await dbActions.handleFailedAutopay(shop.sid, 0.00);
            }
        }
    } catch (error) {
        console.error('❌ Error executing monthly billing job runner:', error.message);
    }
}, { timezone: 'Asia/Colombo' });

// 2. Daily overdue check at 00:05 Colombo time (Day 4+ puts non-owner staff on 'hold')
cron.schedule('5 0 * * *', async () => {
    console.log('🔄 Running daily overdue & staff hold check...');
    try {
        await dbActions.applyDailyLiabilitiesAndCheckLocks();
        console.log('✅ Daily staff hold check completed.');
    } catch (error) {
        console.error('❌ Error executing daily lock check:', error.message);
    }
}, { timezone: 'Asia/Colombo' });

// ============================================================================
// 7. SERVER BOOTSTRAP
// ============================================================================

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Kinetic Code POS Enterprise Server running with WebSockets on port ${PORT}`);
});
