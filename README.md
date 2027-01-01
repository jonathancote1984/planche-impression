# Planche d'impression

Application web locale (aucune dépendance, aucun build) pour imprimer **plusieurs images
sur une même feuille Letter ou A4, à une dimension exacte en mm, cm ou pouces**, et
remplir automatiquement la feuille avant d'imprimer.

**En ligne : https://jonathancote1984.github.io/planche-impression/** (GitHub Pages, dépôt public)
· utilisable telle quelle sur téléphone et ordinateur, installable comme application.

## Démarrer

- **Le plus simple** : ouvrir `index.html` dans Chrome ou Edge (double-clic).
  Tout fonctionne, y compris l'impression.
- **Avec le serveur local** (pour installer l'app comme PWA et l'utiliser hors-ligne) :

  ```bash
  node server.js          # http://localhost:5180
  # ou : npm start
  ```

## Utilisation (3 étapes)

1. **Images** — glisser-déposer, coller (`Ctrl+V`) ou cliquer pour choisir plusieurs
   fichiers. L'ordre de la liste est l'ordre d'impression : glisser les lignes pour
   réordonner, indiquer le nombre de copies (`×N`) pour répéter une image.
   **Chaque ligne a ses propres réglages** : *Remplir / Entier* (l'ajustement de cette
   image, qui remplace le défaut), deux boutons ↺ ↻ pour la **pivoter de 90°**
   (0 → 90 → 180 → 270 ; le degré affiché remet la rotation à 0°) et le bouton
   **déplacer** pour la sortir de la grille et la poser librement sur la feuille.
2. **Dimension** — largeur × hauteur en **mm**, **cm** ou **po** (les préréglages
   2 × 3, 3 × 4, 4 × 6, 5 × 7, 2 × 2 et 3,5 × 2 po sont convertis dans l'unité choisie).
   - *Remplir la case* (défaut) : l'image occupe exactement la case, le surplus est rogné.
   - *Image entière* (défaut) : l'image est réduite pour tenir dans la case (bandes blanches
     possibles). Changer ce défaut s'applique à toutes les images et efface les exceptions.
3. **Feuille & mise en page** — papier Letter (8,5 × 11 po) ou A4, **orientation Auto /
   Portrait / Paysage**, marge, espacement, rotation automatique, traits de coupe, règle
   de calibrage. L'app calcule la grille (colonnes × rangées), centre la grille et
   répartit le reste sur les feuilles suivantes. Cliquer **Imprimer**.
4. **Déplacer / redimensionner une image** — dans l'aperçu, cliquer une image : elle
   s'entoure de 8 poignées. La **glisser** la déplace (elle devient « libre », les autres
   se replacent en grille), **tirer une poignée** change sa largeur / sa hauteur
   (`Maj` = garder les proportions). La barre au-dessus de l'aperçu affiche **X, Y, L, H**
   en mm/cm/po et permet de les taper pour une valeur exacte ; **Retour à la grille**
   la remet dans le flux. Une image libre ne consomme pas de case et garde une seule
   copie ; elle est bornée à l'intérieur de la feuille.
5. **Raccourcis** — image sélectionnée : `Suppr` / `Retour arrière` demande confirmation
   puis la retire, `Ctrl+C`
   la copie, `Ctrl+X` la coupe, `Ctrl+V` colle une copie (décalée de 5 mm à chaque
   collage), `Ctrl+D` duplique la ligne, `Ctrl+Z` annule (suppression, collage,
   duplication, réorganisation, pose/redimensionnement, valeur tapée, ajout de fichiers,
   vidage), `flèches` déplacent de 0,5 mm (`Maj` = 5 mm), `Échap` désélectionne. Sans
   sélection, `←` `→` changent de feuille. `Ctrl+V` colle aussi une image copiée dans un
   autre logiciel (fichier du presse-papiers, prioritaire sur la copie interne).
6. **Confirmation avant de retirer** — le `×` d'une ligne, `Suppr` et « Tout retirer »
   ouvrent une boîte stylée « Retirer cette image ? » (Annuler / Retirer, `Entrée` =
   retirer, `Échap` = annuler) avec « Ne plus demander » ; la case
   « Demander confirmation avant de retirer une image » (étape 3) réactive la demande.
   `Ctrl+Z` reste disponible après coup.
7. **Réorganiser les images** (étape 3) — range **toutes** les images en mosaïque
   compacte : une image libre garde sa largeur × hauteur, une image de la grille prend la
   dimension de case (les copies ×N deviennent des lignes séparées), les plus grandes
   passent d'abord, les autres s'imbriquent autour (rotation 90° permise), pages
   remplies une à une, bloc centré sur chaque feuille. En mode *Auto*, l'orientation
   (portrait / paysage) qui donne le meilleur rangement est retenue ; une image plus
   grande que la zone imprimable est laissée telle quelle (message).
8. **Alignement automatique persistant** — les images rangées par « Réorganiser »
   portent `pos.auto` et **restent alignées** : ajouter ou retirer une image, changer
   papier / format / marge / espacement / taille de case / orientation, changer les
   copies ou dupliquer/coller une image replanifie aussitôt la planche (sans message).
   Dès qu'on déplace, redimensionne, tape X/Y/L/H ou pose librement une image, elle
   passe en `pos.lock` : elle ne bouge plus et les images auto se replacent **autour**
   d'elle (MaxRects avec obstacles, pages verrouillées non recadrées). Les images
   ajoutées sans jamais avoir utilisé « Réorganiser » restent dans la grille normale.

## Impression à la bonne échelle

Dans la fenêtre d'impression du navigateur :

| Réglage | Valeur |
| --- | --- |
| Échelle | **100 %** (« Taille réelle ») — jamais « Ajuster à la page » |
| Marges | **Aucune** |
| En-têtes et pieds de page | **décochés** |

La **règle de calibrage** imprimée au bas de chaque feuille mesure exactement **100 mm**
(ou **101,6 mm = 4 po** en mode impérial) : c'est le témoin de contrôle. Si elle ne mesure
pas la bonne longueur, l'échelle d'impression n'était pas à 100 %.

## Comment ça marche (technique)

- Toutes les dimensions physiques sont conservées en **millimètres** dans l'état, puis
  écrites telles quelles dans le DOM (`width: 50.8mm`). La feuille d'impression est un
  `<div>` de `215.9mm × 279.4mm` (Letter) ou `210mm × 297mm` (A4), avec
  `@page { size: …; margin: 0 }` injecté dynamiquement selon l'orientation retenue.
- Le DOM d'impression (`#printRoot`) est séparé de l'aperçu écran : en `@media print`,
  tout est masqué sauf `#printRoot`, une feuille par page (`break-after: page`).
- Les portraits/paysages sont comparés (`floor((utile + espacement) / (case + espacement))`)
  et la grille la plus dense gagne ; la grille est centrée sur la page.
- Les images sont positionnées en absolu dans une case `overflow: hidden`
  (`object-fit: cover` ou `contain`) ; la rotation totale = quart de tour automatique
  (mode « image entière ») + rotation manuelle de l'image, appliquée par un conteneur
  centré dont largeur/hauteur s'échangent à 90° / 270°.
- **Déplacement au clavier** : `nudgeSelected` = `pos ± 0,5 mm` (ou 5 mm avec `Maj`),
  borné à la page ; une seule étape d'annulation par rafale (1,2 s).
- **Réorganisation** : `maxRectsPack` (MaxRects « Best Short Side Fit ») avec gouttière
  gérée en majorant chaque rectangle de `gap` et le conteneur de `gap` ; `packAll`
  remplit les pages une à une ; `reorganize` essaie 5 ordres de tri × 2 orientations et
  garde le meilleur `(left, pages, ragged)` où `ragged` = somme des (aire du bloc − aire
  utile) par page, puis centre chaque page. Les copies ×N sont clonées en lignes
  séparées parce que `item.pos` porte une position par image.
- **Confirmation** : `askConfirm` / `closeConfirm` avec `confirmAction` (callback), une
  seule boîte à la fois ; `state.confirmDelete` est persisté avec les réglages.
- **Deux régimes de placement** : les images sans `item.pos` remplissent la grille
  (colonnes × rangées, centrée) ; les images avec `item.pos = { page, x, y, w, h }`
  (mm) sont posées en absolu, hors grille, et gardent leur propre taille. Le glisser
  et les poignées travaillent en pixels d'écran convertis en mm via le rectangle rendu
  de la feuille (`pxParMm = largeurRendue / 279.4`), avec aimantation aux marges, au
  centre et aux bords des autres images libres (tolérance 2 mm, pas de 0,5 mm).
- Aucune image n'est ré-encodée : les `blob:` URLs sont utilisées directement, donc la
  qualité d'origine est conservée.
- La PWA (`manifest.webmanifest`, `sw.js`) met en cache la coquille en « réseau d'abord » :
  les mises à jour sont prises immédiatement, et l'app reste utilisable hors-ligne.

## Vérifications faites

- Géométrie mesurée dans le DOM en média `print` : cases **50,800 × 76,200 mm** exactes,
  grille centrée, feutres dans les marges ; feuille **279,4 × 215,9 mm**.
- PDF réel produit par Chrome (`Page.printToPDF`, `preferCSSPageSize`) analysé avec PyMuPDF :
  - Letter paysage : pages **792 × 612 pt = 279,40 × 215,90 mm**, 10 images de
    **50,8 × 76,2 mm** sur la page 1, 2 sur la page 2 (aucune page blanche en trop) ;
  - Letter portrait 3 × 4 po : **612 × 792 pt**, 4 images de 76,2 × 101,6 mm, 3 pages ;
  - A4, 2 × 2 po, 16 copies : **594,96 × 841,92 pt**, 15 images de 50,8 × 50,8 mm puis 1 ;
  - mode « image entière » 4 × 6 po : images 101,6 × 152,4 mm, portraits paysages pivotés
    (bbox 101,6 × 101,6 mm pour un carré centré), 6 pages de 2.
  - Écart maximal observé sur une dimension : **0,1 mm** (arrondi au pixel de Chrome).
- Règle de calibrage lue dans le PDF : **99,987 mm** (cible 100 mm) et **101,586 mm**
  (cible 101,6 mm).
- Réglages par image (PDF 3 × 4 po analysé avec PyMuPDF, page 612 × 792 pt) :
  - image *Remplir* pivotée manuellement 90° → matrice PDF à **90°**, bbox 76,2 × 101,6 mm ;
  - image *Entier* paysage (rotation auto) → **90°**, bbox 67,7 × 101,6 mm centrée ;
  - carré *Entier* → **0°**, bbox 76,2 × 76,2 mm centrée ;
  - retrait d'un ajustement par image → retour au défaut global ; changement du défaut
    global → toutes les exceptions effacées.
- Orientation forcée : Paysage → `@page 279.4mm 215.9mm` (5 × 2 = 10/feuille) ; Portrait →
  `@page 215.9mm 279.4mm` (3 × 3 = 9/feuille).
- Placement libre (PDF Letter paysage relu) : image libre à (10, 10) mm de 60 × 90 → bbox
  PDF **10,05 / 10,05 / 60,06 / 89,96 mm** ; image libre à (150, 15) de 40 × 40 → **150,01 /
  15,08 / 39,97 / 39,95 mm** ; les cases de la grille restent exactes (50,8 × 76,2 mm) et
  aucune poignée ni contour de sélection n'apparaît dans le PDF.
- Glisser / poignées (événements `PointerEvent` réels sur l'aperçu) : déplacement souris →
  x 27 / y 44,5 mm (aimanté au pas de 0,5 mm) ; poignée SE +40 px → largeur 63,8 mm ;
  poignée O −30 px → x 17,2 et largeur 73,6 mm ; poignée N −20 px → y 38,0 et hauteur
  82,7 mm ; SE + `Maj` → 93,1 × 104,7 mm (rapport 0,8897 conservé) ; champs X/Y/L/H bornés
  à la page (x=500 → 219,4 ; L=999 → 279,4) ; « Retour à la grille » et bouton de ligne
  re-basculent l'image ; copie ×3 + glissement → 1 copie libre ; image libre page 2 →
  2 feuilles, 1 cellule sur la feuille 2.
- Raccourcis (événements `KeyboardEvent` / `ClipboardEvent` réels) : clic sur une ligne →
  sélection ; `Ctrl+D` insère « (copie) » juste après la source et `Ctrl+Z` la retire ;
  `Ctrl+C` puis `Ctrl+V` → copie dans la grille, et sur une image libre → décalages
  successifs de +5 puis +10 mm (13,7/35,75 puis 18,7/40,75) ; `Suppr` et `Retour arrière`
  retirent l'image sélectionnée (`selected` remis à null + message) et `Ctrl+Z` la
  restaure avec sa sélection ; flèches 0,5 mm, `Maj` 5 mm, bornées à la page
  (x max 228,6 = 279,4 − 50,8 ; x min 0) ; `Ctrl+X` → 6 → 5 puis collage → 6 (décalée de
  5 mm) ; `Échap` désélectionne (barre cachée, 0 poignée) ; glissement puis `Ctrl+Z`
  remet l'image dans la grille (`pos = null`), `Ctrl+Z` suivant annule l'ajout des
  fichiers ; frappe dans un champ (`#fW` focalisé) : `Suppr` n'efface pas d'image ;
  collage d'un fichier image du presse-papiers → fichier ajouté et copie interne ignorée.
- Confirmation de retrait : `×` d'une ligne → boîte ouverte (titre « Retirer cette image ? »,
  texte nommant l'image, focus sur Annuler, 3 images toujours là) ; Annuler → fermée,
  intacte ; `Échap` → fermée ; Retirer → 2 images + message ; `Ctrl+Z` → 3 ; `Suppr` →
  boîte ; `Entrée` → retirée et sélection vidée ; « Ne plus demander » → `confirmDelete`
  faux, la case de l'étape 3 se décoche, le `×` suivant retire sans boîte ; en recochant
  la case, la boîte revient ; valeur persistée dans `localStorage`.
- Réorganisation (8 images : 2 libres 80×60 et 40×40, une ×2, 5 cases 50,8×76,2) → 9 images
  sur 1 feuille portrait, 9 libres, tailles conservées (`76.2×50.8` ×5, `80×60`, `40×40`,
  `50.8×76.2` ×2), aucun chevauchement, gouttière ≥ 2 mm, rien hors marges, le tout en
  portrait, `Ctrl+Z` → 0 libre et la grille d'origine. 12 images 2×3 po (grille 3×3 → 2
  feuilles) → 11 sur la feuille 1 (bloc 181,8 × 262 mm centré à x = 17,1) + 1 sur la
  feuille 2, orientation portrait, 44 % de la surface ; PDF relu : page 1 = 11 images
  76,2×50,8 / 50,8×76,2 exactes, page 2 = 1 image, Letter portrait 215,9 × 279,4 mm.
  Une image 200×250 (plus grande que la zone utile 199,9 × 263,4) est laissée telle quelle
  et signalée ; les 11 autres tiennent sur 1 feuille (81 %).
- Alignement automatique : 6 images en grille → « Réorganiser » → 6 `pos.auto` ; ajout
  d'une 7e puis de 2 autres → 9 images, 9 auto, 1 feuille, aucun chevauchement ni
  hors-marge ; suppression (boîte + Retirer) → 8 auto, `Ctrl+Z` → 9 auto. Glissement d'une
  image → `pos.lock` (30 / 123,5 mm) ; ajout d'une image → 9 auto + 1 lock, la verrouillée
  garde exactement 30 / 123,5 mm ; espacement 4 mm puis marge 12 mm → 2 feuilles (aucun
  conflit), retour 2 mm / 8 mm → 1 feuille ; `Ctrl+D` sur une image auto → la copie est
  auto et repart dans la mosaïque ; orientation Paysage → 2 feuilles, 0 conflit ;
  « Retour à la grille » sur une image auto → repack auto ; PDF relu : page 1 = 9 images
  (dont la verrouillée à 29,9 / 123,56), page 2 = 2, Letter paysage 279,4 × 215,9 mm.
- Parcours navigateur : ajout de 12 images, préréglages, changement d'unité (conversion
  sans perte de taille physique), copies, navigation de pages, tri par glisser-déposer,
  retrait, tout retirer, réinitialisation, alerte « ne rentre pas », garde-fou 400 images
  par feuille, modales, ouverture en `file://` — **zéro erreur JavaScript**.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `index.html` | structure de l'interface (réglages + aperçu + modales) |
| `styles.css` | thème sombre, composants, styles d'impression |
| `app.js` | état, calcul de la grille, rendu de l'aperçu et des feuilles d'impression |
| `server.js` | serveur statique sans dépendance (port 5180) |
| `manifest.webmanifest`, `sw.js`, `icon*.png/svg` | installation PWA et hors-ligne |
