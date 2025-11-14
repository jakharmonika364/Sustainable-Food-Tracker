import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const dataFile = path.join(__dirname, 'data.json');

function readStore(){
  try{
    const raw = fs.readFileSync(dataFile, 'utf-8');
    return JSON.parse(raw);
  }catch(e){
    return { recent: [], history: [], points: 0, redemptions: [] };
  }
}
function writeStore(store){
  fs.writeFileSync(dataFile, JSON.stringify(store, null, 2));
}

app.get('/api/health', (_req,res) => {
  res.json({ ok: true });
});

app.get('/api/recent', (_req,res) => {
  const store = readStore();
  res.json(store.recent || []);
});

app.get('/api/history', (_req,res) => {
  const store = readStore();
  res.json(store.history || []);
});

// Points endpoints
app.get('/api/points', (_req,res) => {
  const store = readStore();
  let pts = store.points;
  if (typeof pts !== 'number') {
    pts = (store.history||[]).reduce((s,h)=> s + (parseInt(h.points,10)||0), 0);
  }
  res.json({ points: pts });
});

app.post('/api/redeem', (req,res) => {
  const { rewardId, title, cost } = req.body || {};
  if (!cost || isNaN(parseInt(cost,10))) return res.status(400).json({ error: 'invalid cost' });
  const store = readStore();
  const current = typeof store.points === 'number' ? store.points : (store.history||[]).reduce((s,h)=> s + (parseInt(h.points,10)||0), 0);
  if (current < cost) return res.status(400).json({ error: 'insufficient_points' });
  store.points = current - parseInt(cost,10);
  store.redemptions = store.redemptions || [];
  store.redemptions.unshift({ id: rewardId || null, title: title || 'Reward', cost: parseInt(cost,10), time: new Date().toISOString() });
  writeStore(store);
  res.json({ ok: true, points: store.points });
});

app.post('/api/scans', async (req,res) => {
  const { barcode, title } = req.body || {};
  if (!barcode && !title) return res.status(400).json({ error: 'barcode or title required' });
  const store = readStore();
  let item = null;
  if (barcode && /^[0-9]{8,14}$/.test(String(barcode))) {
    try{
      const r = await fetch(`https://world.openfoodfacts.org/api/v0/product/${barcode}.json`);
      const data = await r.json();
      if (data && data.status === 1 && data.product) {
        const name = data.product.product_name || data.product.brands || (`Product ${barcode}`);
        const rawNutri = (data.product.nutriscore_grade || data.product.nutriscore_grade_producer || data.product.nutrition_grades || data.product.nutrition_grade_fr || '').toString().trim().toUpperCase();
        const nutri = (/^[A-E]$/.test(rawNutri) ? rawNutri : (/vegan|plant|fruit|veg|bean|chickpea|oat|almond/i.test(name) ? 'A' : 'B'));
        const ecoGrade = (data.product.ecoscore_grade || '').toUpperCase();
        // Try to get carbon from nutriments if available
        const nutr = data.product.nutriments || {};
        let carbon = null;
        const keys = ['carbon-footprint_100g','carbon-footprint_100g_estimate','carbon-footprint-from-meat-or-fish_100g'];
        for (const k of keys) {
          if (typeof nutr[k] === 'number') { carbon = nutr[k] / 1000; break; } // convert g to kg if value seems in g
        }
        if (carbon === null && typeof nutr['carbon-footprint_100g'] === 'string') {
          const v = parseFloat(nutr['carbon-footprint_100g']);
          if (!Number.isNaN(v)) carbon = v / 1000;
        }
        // Fallback heuristic if not present
        if (carbon === null) {
          const low = /apple|banana|lettuce|spinach|oat|almond|plant|vegan|bean|chickpea|pasta/i.test(name);
          carbon = Number(((low ? 0.3 : 1.2) + Math.random()*0.6).toFixed(2));
        } else {
          carbon = Number(carbon.toFixed(2));
        }
        item = {
          title: name,
          health: nutri,
          eco: ecoGrade ? `Eco ${ecoGrade}` : `Eco ${['A','B','C','D'][Math.floor(Math.random()*4)]}`,
          carbon,
          barcode: String(barcode),
          time: new Date().toLocaleString()
        };
      }
    }catch(e){ /* fall back below */ }
  }
  if (!item) {
    const name = title || `Product ${barcode || ''}`.trim();
    item = {
      title: name,
      health: ['A','B','C','D'][Math.floor(Math.random()*4)],
      eco: ['Eco A','Eco B','Eco C','Eco D'][Math.floor(Math.random()*4)],
      carbon: Number((((/apple|banana|lettuce|spinach|oat|almond|plant|vegan|bean|chickpea|pasta/i.test(name)) ? 0.3 : 1.2) + Math.random()*0.6).toFixed(2)),
      barcode: String(barcode || title || ''),
      time: new Date().toLocaleString()
    };
  }
  // recent (cap 10)
  store.recent = [item, ...(store.recent||[])].slice(0,10);
  // history append richer entry
  store.history = [{ title: item.title, time: item.time, nutri: item.health, eco: item.eco, carbon: item.carbon, points: 10 }, ...(store.history||[])];
  // increment points
  store.points = (typeof store.points === 'number' ? store.points : 0) + 10;
  writeStore(store);
  res.json({ ok: true, item });
});

app.delete('/api/recent/:index', (req,res) => {
  const i = parseInt(req.params.index, 10);
  const store = readStore();
  if (!Array.isArray(store.recent) || i<0 || i>=store.recent.length) return res.status(400).json({ error: 'invalid index' });
  store.recent.splice(i,1);
  writeStore(store);
  res.json({ ok: true });
});

app.delete('/api/history/:index', (req,res) => {
  const i = parseInt(req.params.index, 10);
  const store = readStore();
  if (!Array.isArray(store.history) || i<0 || i>=store.history.length) return res.status(400).json({ error: 'invalid index' });
  store.history.splice(i,1);
  writeStore(store);
  res.json({ ok: true });
});

// Seed demo scans
app.post('/api/seed', (req,res) => {
  const store = readStore();
  const now = new Date();
  const demo = [
    { title: 'Organic Apples', nutri: 'A', eco: 'Eco A', carbon: 0.42, points: 15 },
    { title: 'Almond Milk', nutri: 'A', eco: 'Eco C', carbon: 0.68, points: 10 },
    { title: 'Whole Grain Bread', nutri: 'B', eco: 'Eco B', carbon: 0.85, points: 12 },
    { title: 'Greek Yogurt', nutri: 'B', eco: 'Eco A', carbon: 1.10, points: 13 }
  ].map((x, idx) => ({
    title: x.title,
    time: new Date(now.getTime() - (idx*3600*1000)).toLocaleString(),
    nutri: x.nutri,
    eco: x.eco,
    carbon: x.carbon,
    points: x.points
  }));

  // history newest first
  store.history = [...demo, ...(store.history||[])];
  // recent derived from demo (map to recent schema)
  const recentItems = demo.map(d => ({ title: d.title, time: d.time, health: d.nutri, eco: d.eco, carbon: d.carbon }));
  store.recent = [...recentItems, ...(store.recent||[])].slice(0,10);
  // compute points from history
  store.points = (store.history||[]).reduce((s,h)=> s + (parseInt(h.points,10)||0), 0);
  writeStore(store);
  res.json({ ok: true, added: demo.length });
});

app.listen(PORT, () => {
  // Ensure data file exists
  if (!fs.existsSync(dataFile)) writeStore({ recent: [], history: [] });
  console.log(`API running on http://localhost:${PORT}`);
});

// Serve static frontend files from project root (one level up from server/)
const staticDir = path.join(__dirname, '..');
app.use(express.static(staticDir));
