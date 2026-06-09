// ============================================================
//  PEARLA TEA — Stripe Payment Server
//  ⚠️  SETUP: See README below, then run: node index.js
// ============================================================
//
//  1. Install Node.js from https://nodejs.org (LTS version)
//  2. Open Terminal and cd to this folder:
//       cd "/Users/jchen570/Desktop/Pearla Tea Website/server"
//  3. Install dependencies:
//       npm install
//  4. Create a .env file with:
//       STRIPE_SECRET_KEY=sk_live_XXXX   (from stripe.com/dashboard)
//       STRIPE_WEBHOOK_SECRET=whsec_XXXX (from stripe webhooks)
//       FIREBASE_PROJECT_ID=your-project-id
//  5. Run the server:
//       node index.js
//  6. For production, deploy to Railway.app or Render.com
//     (free tier available) and update your fetch URL in order.html
//
// ============================================================

require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const stripe   = require('stripe')(process.env.STRIPE_SECRET_KEY);
const admin    = require('firebase-admin');

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Firebase Admin (for webhook to update order status) ──
// Download serviceAccountKey.json from Firebase Console →
// Project Settings → Service Accounts → Generate New Private Key
// Place it in this /server folder
let firebaseInitialised = false;
try {
  const serviceAccount = require('./serviceAccountKey.json');
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  firebaseInitialised = true;
  console.log('✅ Firebase Admin initialised');
} catch {
  console.warn('⚠️  serviceAccountKey.json not found — webhook order updates disabled.');
  console.warn('   Download it from Firebase Console → Project Settings → Service Accounts');
}

// ── CORS ──────────────────────────────────────────────────
app.use(cors({
  origin: [
    'http://localhost:3000',
    'http://127.0.0.1:5500',  // Live Server (VS Code)
    'http://localhost:5500',
    'https://pearlatea.com',
    'https://www.pearlatea.com'
  ]
}));

// ── Raw body for Stripe webhooks ──────────────────────────
app.use('/api/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());

// ── Health check ──────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({ status: 'Pearla Tea payment server running 🧋', stripe: !!process.env.STRIPE_SECRET_KEY });
});

// ── Create Stripe Checkout Session ────────────────────────
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const { orderId, items, delivFee, userId } = req.body;
    if (!orderId || !items?.length) {
      return res.status(400).json({ error: 'Missing orderId or items' });
    }

    // Build line items for Stripe
    const lineItems = items.map(item => ({
      price_data: {
        currency: 'gbp',
        product_data: {
          name: item.name,
          description: [
            `${item.sugar}% sugar`,
            `${item.ice} ice`,
            item.size,
            ...(item.toppings?.length ? [item.toppings.join(', ')] : [])
          ].join(' · ')
        },
        unit_amount: Math.round(item.price * 100) // pence
      },
      quantity: item.qty
    }));

    if (delivFee && delivFee > 0) {
      lineItems.push({
        price_data: {
          currency: 'gbp',
          product_data: { name: 'Delivery Fee' },
          unit_amount: Math.round(delivFee * 100)
        },
        quantity: 1
      });
    }

    // Base URL (update when deploying)
    const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5500';

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: lineItems,
      mode: 'payment',
      success_url: `${BASE_URL}/order-success.html?order=${orderId}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:  `${BASE_URL}/order.html`,
      metadata: { orderId, userId },
      payment_intent_data: {
        metadata: { orderId, userId }
      },
      custom_text: {
        submit: { message: 'Your order will be freshly made at Pearla Tea 🧋' }
      }
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Checkout session error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Stripe Webhook ────────────────────────────────────────
// Add this URL in Stripe Dashboard → Webhooks:
// https://your-server.com/api/webhook
// Events to listen for: checkout.session.completed
app.post('/api/webhook', async (req, res) => {
  const sig     = req.headers['stripe-signature'];
  const secret  = process.env.STRIPE_WEBHOOK_SECRET;

  if (!secret) {
    console.warn('STRIPE_WEBHOOK_SECRET not set — skipping webhook verification');
    return res.status(200).send('OK');
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, secret);
  } catch (err) {
    console.error('Webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const { orderId } = session.metadata;

    console.log(`✅ Payment confirmed for order: ${orderId}`);

    if (firebaseInitialised && orderId) {
      try {
        await admin.firestore().collection('orders').doc(orderId).update({
          paid:              true,
          status:            'confirmed',
          stripeSessionId:   session.id,
          paidAt:            admin.firestore.FieldValue.serverTimestamp()
        });
        console.log(`   Firestore order ${orderId} → confirmed`);
      } catch (err) {
        console.error('   Firestore update error:', err);
      }
    }
  }

  res.json({ received: true });
});

// ── Start ─────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🧋 Pearla Tea payment server running on port ${PORT}`);
  console.log(`   Health check: http://localhost:${PORT}`);
  console.log(`   Stripe key set: ${!!process.env.STRIPE_SECRET_KEY}`);
  if (!process.env.STRIPE_SECRET_KEY) {
    console.warn('\n⚠️  STRIPE_SECRET_KEY is not set in .env — payments will not work');
    console.warn('   Get your key from https://dashboard.stripe.com/apikeys\n');
  }
});
