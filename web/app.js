import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase, ref, set, update, onValue, serverTimestamp, increment
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyAozgsHcBCzNJfe8XeGnCa-W-lHRYHKtzs",
  authDomain: "smartstock-iiot.firebaseapp.com",
  databaseURL: "https://smartstock-iiot-default-rtdb.firebaseio.com",
  projectId: "smartstock-iiot",
  storageBucket: "smartstock-iiot.firebasestorage.app",
  messagingSenderId: "910059318932",
  appId: "1:910059318932:web:3fb28be99e6fd9184bce81",
  measurementId: "G-YJGW5LRYS1"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const CATEGORY_BY_ZONE = {
  A: "Boissons",
  B: "Réfrigéré",
  C: "Alimentaire",
  D: "Non alimentaire"
};

const KNOWN_UIDS = {
  "82080202": { nom: "Yaourt", zone: "B" },
  "3210FA05": { nom: "Makarouna", zone: "C" },
  "59ABAA29": { nom: "eau", zone: "A" }
};

let products = {};
let movements = {};
let isLocked = false;
let unsubListeners = [];
let inactivityTimer = null;

// --- Canal direct vers la fenêtre simulation3d.html (sans Firebase) ---
const simChannel = typeof BroadcastChannel !== "undefined"
  ? new BroadcastChannel("smartstock_3d_sync")
  : null;

function envoyerVersSimulation(payload) {
  const msg = { ...payload, timestamp: Date.now() };
  try {
    if (simChannel) simChannel.postMessage(msg);
    localStorage.setItem("smartstock_3d_cmd", JSON.stringify(msg));
  } catch (err) {
    console.warn("Erreur envoi simulation 3D :", err);
  }
}

// --- Sécurité : validation stricte et contrôle de session ---
function requireAuthorizedOperator() {
  if (!auth.currentUser) {
    throw new Error("Authentification Firebase requise.");
  }
  if (isLocked) {
    throw new Error("Poste verrouillé en lecture seule. Déverrouillez d'abord.");
  }
  return auth.currentUser;
}

function validateZone(z) {
  return ["A", "B", "C", "D"].includes(z);
}

function validateRfid(uid) {
  const clean = String(uid || "").trim().toUpperCase();
  return KNOWN_UIDS[clean] ? clean : null;
}

function updateLockUi() {
  const btnLock = document.getElementById("btn-lock");
  const stateLabel = document.getElementById("security-state");
  if (btnLock) {
    btnLock.textContent = isLocked ? "🔓 Déverrouiller" : "🔒 Verrouiller";
    btnLock.classList.toggle("locked", isLocked);
  }
  if (stateLabel) {
    stateLabel.textContent = !auth.currentUser
      ? "Non authentifié"
      : isLocked
      ? "Lecture seule (verrouillé)"
      : "Sécurisé · Firebase Temps Réel";
  }
}

function resetInactivityTimer() {
  clearTimeout(inactivityTimer);
  if (!auth.currentUser) return;
  inactivityTimer = setTimeout(() => {
    isLocked = true;
    updateLockUi();
  }, 10 * 60 * 1000); // Verrouillage automatique après 10 min
}

["pointerdown", "keydown"].forEach((evt) => {
  window.addEventListener(evt, resetInactivityTimer);
});

// --- Navigation entre les 6 onglets ---
const VIEW_TITLES = {
  dashboard: "Tableau de bord",
  products: "Produits",
  rfid: "Réception RFID",
  picking: "Prélèvement",
  robot: "Robot",
  history: "Historique"
};

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`view-${view}`)?.classList.add("active");
    document.getElementById("page-title").textContent = VIEW_TITLES[view] || "SmartStock";
  });
});

// Horloge
setInterval(() => {
  const d = new Date();
  document.getElementById("clock").textContent = d.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit"
  });
}, 1000);

// --- Connexion / Déconnexion / Verrouillage ---
document.getElementById("login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const errEl = document.getElementById("login-error");
  errEl.style.display = "none";

  try {
    await signInWithEmailAndPassword(auth, email, password);
    document.getElementById("login-password").value = "";
  } catch (err) {
    errEl.textContent = "Email ou mot de passe incorrect.";
    errEl.style.display = "block";
  }
});

document.getElementById("btn-logout")?.addEventListener("click", async () => {
  await signOut(auth);
});

document.getElementById("btn-lock")?.addEventListener("click", () => {
  if (!auth.currentUser) return;
  isLocked = !isLocked;
  updateLockUi();
});

function detachFirebaseListeners() {
  unsubListeners.forEach((u) => u());
  unsubListeners = [];
  products = {};
  movements = {};
}

function attachFirebaseListeners() {
  detachFirebaseListeners();

  const u1 = onValue(ref(db, "produits"), (snap) => {
    products = snap.val() || {};
    renderAll();
  });

  const u2 = onValue(ref(db, "mouvements"), (snap) => {
    movements = snap.val() || {};
    const list = Object.values(movements).sort((a, b) => (b.date || 0) - (a.date || 0));
    if (list[0]) remplirFormulaireRfid(list[0]);
    renderHistory();
  });

  const u3 = onValue(ref(db, "robot_status/main"), (snap) => {
    const r = snap.val();
    if (!r) return;
    document.getElementById("kpi-robot").textContent = r.status || "En attente";
    document.getElementById("robot-status-text").textContent = r.status || "En attente";
    document.getElementById("robot-zone-text").textContent = r.targetZone || r.currentZone || "BASE";
  });

  unsubListeners = [u1, u2, u3];
}

onAuthStateChanged(auth, (user) => {
  const loginScreen = document.getElementById("login-screen");
  const emailLabel = document.getElementById("operator-email");

  if (user) {
    loginScreen.style.display = "none";
    emailLabel.textContent = user.email || "Magasinier";
    isLocked = false;
    resetInactivityTimer();
    updateLockUi();
    attachFirebaseListeners();
  } else {
    detachFirebaseListeners();
    clearTimeout(inactivityTimer);
    emailLabel.textContent = "Non connecté";
    isLocked = true;
    updateLockUi();
    loginScreen.style.display = "flex";
    renderAll();
    renderHistory();
  }
});

// --- Remplissage automatique depuis ESP32 ---
function remplirFormulaireRfid(scan) {
  const uid = validateRfid(scan?.uid);
  if (!uid) return;
  const info = KNOWN_UIDS[uid];
  document.getElementById("rfid-id").value = uid;
  document.getElementById("rfid-name").value = scan.nom || info.nom;
  document.getElementById("rfid-qty").value = Math.max(1, Number(scan.quantite) || 1);
  document.getElementById("rfid-zone").value = validateZone(scan.zone) ? scan.zone : info.zone;
}

// --- Rendu sécurisé (textContent uniquement, pas d'injection HTML) ---
function createCell(text) {
  const td = document.createElement("td");
  td.textContent = String(text ?? "—");
  return td;
}

function renderAll() {
  const entries = Object.entries(products);
  let totalUnits = 0;
  const zones = { A: 0, B: 0, C: 0, D: 0 };

  entries.forEach(([uid, p]) => {
    const qty = Math.max(0, Number(p.stock) || 0);
    const z = validateZone(p.zone) ? p.zone : KNOWN_UIDS[uid]?.zone || "D";
    totalUnits += qty;
    zones[z] += qty;
  });

  document.getElementById("kpi-refs").textContent = entries.length;
  document.getElementById("kpi-units").textContent = totalUnits;
  document.getElementById("zone-a-qty").textContent = zones.A;
  document.getElementById("zone-b-qty").textContent = zones.B;
  document.getElementById("zone-c-qty").textContent = zones.C;
  document.getElementById("zone-d-qty").textContent = zones.D;

  const query = (document.getElementById("search-input")?.value || "").toLowerCase();
  const zFilter = document.getElementById("zone-filter")?.value || "ALL";
  const tbody = document.getElementById("products-tbody");
  tbody.innerHTML = "";

  entries.forEach(([uid, p]) => {
    const nom = p.nom || KNOWN_UIDS[uid]?.nom || "Inconnu";
    const zone = validateZone(p.zone) ? p.zone : KNOWN_UIDS[uid]?.zone || "D";
    const qty = Math.max(0, Number(p.stock) || 0);
    if (zFilter !== "ALL" && zone !== zFilter) return;
    if (query && !nom.toLowerCase().includes(query) && !uid.toLowerCase().includes(query)) return;

    const tr = document.createElement("tr");
    tr.append(
      createCell(nom),
      createCell(uid),
      createCell(zone),
      createCell(CATEGORY_BY_ZONE[zone]),
      createCell(qty),
      createCell(p.expiration || "—"),
      createCell(qty <= 0 ? "Rupture" : qty <= 5 ? "À surveiller" : "En stock")
    );
    tbody.appendChild(tr);
  });

  const pickSel = document.getElementById("pick-product");
  const current = pickSel.value;
  pickSel.innerHTML = "";
  entries
    .filter(([, p]) => (Number(p.stock) || 0) > 0)
    .forEach(([uid, p]) => {
      const opt = document.createElement("option");
      opt.value = uid;
      opt.textContent = `${p.nom || KNOWN_UIDS[uid]?.nom} (${uid} · ${p.stock})`;
      pickSel.appendChild(opt);
    });
  if (current) pickSel.value = current;
}

function renderHistory() {
  const tbody = document.getElementById("history-tbody");
  tbody.innerHTML = "";
  Object.values(movements)
    .sort((a, b) => (b.date || 0) - (a.date || 0))
    .slice(0, 30)
    .forEach((m) => {
      const tr = document.createElement("tr");
      const dateTxt = typeof m.date === "number" ? new Date(m.date).toLocaleDateString("fr-FR") : "—";
      const delta = m.type === "SORTIE" ? `-${m.quantite}` : `+${m.quantite}`;
      tr.append(
        createCell(m.nom || m.uid),
        createCell(m.type === "SORTIE" ? "Sortie FEFO" : "Entrée"),
        createCell(m.zone || "—"),
        createCell(dateTxt),
        createCell(delta)
      );
      tbody.appendChild(tr);
    });
}

document.getElementById("search-input")?.addEventListener("input", renderAll);
document.getElementById("zone-filter")?.addEventListener("change", renderAll);

// --- Actions protégées ---
document.getElementById("rfid-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const user = requireAuthorizedOperator();
    const uid = validateRfid(document.getElementById("rfid-id").value);
    const nom = document.getElementById("rfid-name").value.trim().slice(0, 60);
    const quantite = Math.floor(Number(document.getElementById("rfid-qty").value));
    const zone = document.getElementById("rfid-zone").value;
    const exp = document.getElementById("rfid-exp").value || null;

    if (!uid) return alert("Badge non autorisé (utilisez un des 3 badges ESP32).");
    if (!validateZone(zone) || !nom || quantite < 1 || quantite > 500) {
      return alert("Vérifiez les champs du formulaire.");
    }

    const mvtId = `${uid}_${Date.now().toString(16)}`;
    const updates = {
      [`produits/${uid}/nom`]: nom,
      [`produits/${uid}/stock`]: increment(quantite),
      [`produits/${uid}/entrees`]: increment(quantite),
      [`produits/${uid}/enStock`]: true,
      [`produits/${uid}/zone`]: zone,
      [`produits/${uid}/derniereMaj`]: serverTimestamp(),
      ["inventaire/stockTotal"]: increment(quantite),
      ["inventaire/totalEntrees"]: increment(quantite),
      [`mouvements/${mvtId}`]: {
        uid, nom, type: "ENTREE", quantite, zone,
        operateur: user.email,
        date: serverTimestamp()
      }
    };
    if (exp) updates[`produits/${uid}/expiration`] = exp;

    await update(ref(db), updates);
    envoyerVersSimulation({ id: mvtId, action: "ENTREE", rfid: uid, produit: nom, zone, quantite });
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("pick-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const user = requireAuthorizedOperator();
    const uid = validateRfid(document.getElementById("pick-product").value);
    const reqQty = Math.floor(Number(document.getElementById("pick-qty").value));
    if (!uid || !products[uid]) return alert("Aucun lot disponible.");

    const currentStock = Number(products[uid].stock) || 0;
    const quantite = Math.min(Math.max(1, reqQty), currentStock);
    if (quantite <= 0) return alert("Stock insuffisant.");

    const nom = products[uid].nom || KNOWN_UIDS[uid].nom;
    const zone = products[uid].zone || KNOWN_UIDS[uid].zone;
    const mvtId = `${uid}_${Date.now().toString(16)}`;

    await update(ref(db), {
      [`produits/${uid}/stock`]: increment(-quantite),
      [`produits/${uid}/sorties`]: increment(quantite),
      [`produits/${uid}/enStock`]: currentStock - quantite > 0,
      [`produits/${uid}/derniereMaj`]: serverTimestamp(),
      ["inventaire/stockTotal"]: increment(-quantite),
      ["inventaire/totalSorties"]: increment(quantite),
      [`mouvements/${mvtId}`]: {
        uid, nom, type: "SORTIE", quantite, zone,
        operateur: user.email,
        date: serverTimestamp()
      }
    });

    envoyerVersSimulation({ id: mvtId, action: "SORTIE", rfid: uid, produit: nom, zone, quantite });
  } catch (err) {
    alert(err.message);
  }
});
function appliquerEtatRobotSim(etat) {
  if (!etat || etat.type !== "ROBOT_STATE") return;
  document.getElementById("kpi-robot").textContent = etat.status;
  document.getElementById("robot-status-text").textContent = etat.status;
  document.getElementById("robot-zone-text").textContent = etat.targetZone || etat.currentZone || "BASE";
  if (auth.currentUser && !isLocked) {
    set(ref(db, "robot_status/main"), {
      status: etat.status,
      currentZone: etat.currentZone || "BASE",
      targetZone: etat.targetZone || null,
      updatedAt: serverTimestamp()
    }).catch(() => {});
  }
}

if (simChannel) {
  simChannel.onmessage = (e) => appliquerEtatRobotSim(e.data);
}
window.addEventListener("storage", (e) => {
  if (e.key === "smartstock_robot_state" && e.newValue) {
    try { appliquerEtatRobotSim(JSON.parse(e.newValue)); } catch {}
  }
});
document.getElementById("btn-dispatch-robot")?.addEventListener("click", async () => {
  try {
    const user = requireAuthorizedOperator();
    const targetZone = document.getElementById("robot-target-zone").value;
    if (!validateZone(targetZone)) return;

    await set(ref(db, "robot_status/main"), {
      status: "En déplacement",
      currentZone: "BASE",
      targetZone,
      operateur: user.email,
      updatedAt: serverTimestamp()
    });
    envoyerVersSimulation({ id: `ROB_${Date.now()}`, deplacer: true, zone: targetZone });
  } catch (err) {
    alert(err.message);
  }
});