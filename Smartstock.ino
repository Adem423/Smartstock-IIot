/*
 * Système d'inventaire intelligent : ESP32 + RC522 + Firebase Realtime Database
 * Bibliothèques à installer : "MFRC522" et "ArduinoJson" (version 7)
 * Moniteur serie (115200, envoyer avec Entree) : E = ENTREE, S = SORTIE, A = automatique
 */
#include <SPI.h>
#include <MFRC522.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// ---------- A COMPLETER ----------
const char* WIFI_SSID    = ".....";
const char* WIFI_MDP     = ".........";
const char* API_KEY      = "AIzaSyAozgsHcBCzNJfe8XeGnCa-W-lHRYHKtzs";
const char* DATABASE_URL = "https://smartstock-iiot-default-rtdb.firebaseio.com"; // sans "/" final
const char* USER_EMAIL   = "............";      // compte créé dans Authentication
const char* USER_MDP     = ".........";

// ---------- BROCHES ----------
#define PIN_SS    5
#define PIN_RST  21
#define PIN_SCK  18
#define PIN_MISO 19
#define PIN_MOSI 23

MFRC522 rfid(PIN_SS, PIN_RST);

String idToken;                    // jeton d'authentification Firebase
unsigned long dateToken = 0;       // moment d'obtention du jeton
String dernierUID;
char modeChoisi = 'A';   // 'E' entree, 'S' sortie, 'A' automatique
unsigned long derniereLecture = 0;

// ---------- NOMS DES PRODUITS ----------
// Remplacez les UID 2 et 3 par ceux lus sur le moniteur serie, et les noms par les votres
struct Produit { const char* uid; const char* nom; };
const Produit PRODUITS[] = {
  {"82080202", "Yaourt"},
  {"3210FA05", "Makarouna"},
  {"59ABAA29", "eau"},
};

String nomProduit(const String& uid) {
  for (const Produit& p : PRODUITS) {
    if (uid == p.uid) return p.nom;
  }
  return "Inconnu";
}

// ---------- TEST DU MODULE RFID ----------
bool testerRFID() {
  rfid.PCD_Init();
  delay(100);
  byte version = rfid.PCD_ReadRegister(MFRC522::VersionReg);
  Serial.printf("[TEST RFID] Version : 0x%02X -> ", version);

  if (version == 0x00 || version == 0xFF) {
    Serial.println("ECHEC (verifier soudures, cablage, 3V3)");
    return false;
  }
  Serial.println("OK, module detecte");
  return true;
}

// ---------- CONNEXION WIFI ----------
void connecterWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  Serial.print("[WIFI] Connexion");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_MDP);

  unsigned long debut = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - debut < 15000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " OK" : " ECHEC");
}

// ---------- AUTHENTIFICATION FIREBASE ----------
bool connecterFirebase() {
  if (WiFi.status() != WL_CONNECTED) return false;

  WiFiClientSecure client;
  client.setInsecure();   // prototype : certificat du serveur non verifie
  HTTPClient http;

  String url = String("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=") + API_KEY;
  http.begin(client, url);
  http.addHeader("Content-Type", "application/json");

  JsonDocument requete;
  requete["email"] = USER_EMAIL;
  requete["password"] = USER_MDP;
  requete["returnSecureToken"] = true;
  String corps;
  serializeJson(requete, corps);

  int code = http.POST(corps);
  bool ok = false;

  if (code == 200) {
    JsonDocument reponse;
    if (!deserializeJson(reponse, http.getString())) {
      idToken = reponse["idToken"].as<String>();
      dateToken = millis();
      ok = true;
    }
  }
  Serial.printf("[FIREBASE] Authentification : %s (code %d)\n", ok ? "OK" : "ECHEC", code);
  http.end();
  return ok;
}

// ---------- DETECTION AUTOMATIQUE ENTREE / SORTIE ----------
// Lit dans Firebase si l'etiquette est deja en stock.
bool lireEtat(const String& uid, bool& enStock) {
  connecterWiFi();
  if (WiFi.status() != WL_CONNECTED) return false;

  // Le jeton expire apres 1 heure : on le renouvelle un peu avant
  if (idToken.isEmpty() || millis() - dateToken > 3500000UL) {
    if (!connecterFirebase()) return false;
  }

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.begin(client, String(DATABASE_URL) + "/produits/" + uid + "/enStock.json?auth=" + idToken);

  int code = http.GET();
  if (code == 200) {
    enStock = (http.getString() == "true");   // "null" = etiquette inconnue
  } else {
    Serial.printf("[FIREBASE] Erreur de lecture %d\n", code);
    idToken = "";
  }
  http.end();
  return code == 200;
}

// ---------- ENVOI D'UN MOUVEMENT ----------
// Une seule requete met a jour le stock, les compteurs et l'historique.
bool envoyerMouvement(const String& uid, bool entree) {
  String produit = "produits/" + uid;
  String mouvement = "mouvements/" + uid + "_" + String(esp_random(), HEX);
  String compteur = produit + (entree ? "/entrees" : "/sorties");

  JsonDocument doc;
  // "increment" : le calcul est fait par le serveur Firebase
  doc[produit + "/stock"][".sv"]["increment"] = entree ? 1 : -1;
  doc[compteur][".sv"]["increment"] = 1;
  doc[produit + "/enStock"] = entree;
  doc[produit + "/nom"] = nomProduit(uid);
  doc[produit + "/derniereMaj"][".sv"] = "timestamp";
  // Totaux du magasin
  doc["inventaire/stockTotal"][".sv"]["increment"] = entree ? 1 : -1;
  doc[entree ? "inventaire/totalEntrees" : "inventaire/totalSorties"][".sv"]["increment"] = 1;
  doc[mouvement]["uid"] = uid;
  doc[mouvement]["nom"] = nomProduit(uid);
  doc[mouvement]["type"] = entree ? "ENTREE" : "SORTIE";
  doc[mouvement]["date"][".sv"] = "timestamp";

  String corps;
  serializeJson(doc, corps);

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.begin(client, String(DATABASE_URL) + "/.json?auth=" + idToken);
  http.addHeader("Content-Type", "application/json");

  int code = http.PATCH(corps);
  if (code != 200) {
    Serial.printf("[FIREBASE] Erreur %d : %s\n", code, http.getString().c_str());
    idToken = "";   // forcer une nouvelle authentification au prochain essai
  }
  http.end();
  return code == 200;
}

// ---------- LECTURE DE L'UID ----------
String lireUID() {
  String uid;
  char octet[3];
  for (byte i = 0; i < rfid.uid.size; i++) {
    sprintf(octet, "%02X", rfid.uid.uidByte[i]);
    uid += octet;
  }
  return uid;
}

// ---------- INITIALISATION ----------
void setup() {
  Serial.begin(115200);
  delay(1000);
  Serial.println("\n=== INVENTAIRE INTELLIGENT ===");

  SPI.begin(PIN_SCK, PIN_MISO, PIN_MOSI, PIN_SS);

  // Le programme n'avance que si le lecteur RFID repond
  while (!testerRFID()) delay(2000);

  connecterWiFi();
  connecterFirebase();
  Serial.println("Mode automatique. Tapez E (entree), S (sortie) ou A (auto).");
}

// ---------- BOUCLE PRINCIPALE ----------
void loop() {
  // Commandes du moniteur serie : E, S ou A
  while (Serial.available()) {
    char c = toupper(Serial.read());
    if (c == 'E' || c == 'S' || c == 'A') {
      modeChoisi = c;
      dernierUID = "";
      if (c == 'E') Serial.println("Mode : ENTREE");
      else if (c == 'S') Serial.println("Mode : SORTIE");
      else Serial.println("Mode : AUTOMATIQUE");
    }
  }

  // Surveillance : si le RC522 ne repond plus, on le reinitialise
  static unsigned long dernierTest = 0;
  if (millis() - dernierTest > 2000) {
    dernierTest = millis();
    byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);
    if (v == 0x00 || v == 0xFF) {
      Serial.println("[RFID] Lecteur muet, reinitialisation");
      rfid.PCD_Init();
    }
  }

  // Attente d'une etiquette
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) {
    delay(50);
    return;
  }

  String uid = lireUID();
  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  // Anti double lecture : meme etiquette ignoree pendant 5 secondes
  if (uid == dernierUID && millis() - derniereLecture < 5000) return;

  Serial.println("Produit detecte : " + nomProduit(uid) + " (UID " + uid + ")");

  bool enStock = false;
  if (!lireEtat(uid, enStock)) {
    Serial.println("NON enregistre : verifier le reseau ou Firebase");
    rfid.PCD_Init();   // reactive le lecteur
    return;
  }
  bool entree = !enStock;   // automatique : absent -> ENTREE, present -> SORTIE
  if (modeChoisi == 'E') entree = true;
  if (modeChoisi == 'S') entree = false;

  if (envoyerMouvement(uid, entree)) {
    Serial.println(String(entree ? "ENTREE enregistree : " : "SORTIE enregistree : ") + nomProduit(uid));
    dernierUID = uid;
    derniereLecture = millis();
  } else {
    Serial.println("NON enregistre : verifier le reseau ou les regles");
  }

  // Le Wi-Fi peut faire chuter le 3V3 et reinitialiser le RC522 :
  // on le reactive pour lire l'etiquette suivante
  rfid.PCD_Init();
  delay(100);



  Serial.println("Pret : presentez une etiquette...");
}