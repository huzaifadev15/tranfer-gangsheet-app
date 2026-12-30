import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./gang-sheet.css";
import { useFabricCanvas } from "./useFabricCanvas";
import { coveragePercent } from "./binPacking";
import { ingestFile, ingestImageUrl } from "./fileIngestion";
import { saveDraft, restoreDraft } from "./persistence";
import { ftToIn, SHEET_WIDTH_IN } from "./units";
import LeftPanel from "./LeftPanel";
import CanvasArea from "./CanvasArea";
import RightPanel from "./RightPanel";
import SheetSizeControl from "./SheetSizeControl";
import NamesNumbersModal from "./NamesNumbersModal";
import UploadModal from "./UploadModal";
import IssuePanel from "./IssuePanel";
import ImageOptionsPanel from "./ImageOptionsPanel";
import SettingsPopover from "./SettingsPopover";
import ConfirmModal from "./ConfirmModal";
import RecolorModal from "./RecolorModal";
import { removeBackground } from "./imageOps";
import AutoBuilderModal from "./AutoBuilderModal";
import { findOverlaps, findOutOfBounds, MIN_GAP_IN } from "./overlap";
import Icon from "./Icon";
import StartModal from "./StartModal";

const MATERIALS = ["DTF", "UV DTF", "Glitter", "Glow in the Dark", "Gold Foil", "Silver Foil"];

// Storefront film-style option values (see the DTF gang sheet PDP section in
// the theme) mapped onto the material names used here.
const FILM_TO_MATERIAL = {
  "vivid-af": "DTF",
  "uv-dtf": "UV DTF",
  glitter: "Glitter",
  "glow-in-dark": "Glow in the Dark",
  "gold-foil": "Gold Foil",
  "silver-foil": "Silver Foil",
};

function materialFromFilm(film) {
  if (!film) return null;
  return FILM_TO_MATERIAL[String(film).toLowerCase()] ?? null;
}

const DEFAULT_SETTINGS = {
  canvasMarginIn: 1,
  imageMarginIn: 1,
  showImageBorders: true,
  imageSnapping: false,
  allowOverlaps: false,
};

function makeTempId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function GangSheetBuilderApp({
  shop,
  initialSheetFt = null,
  initialFilm = null,
  initialPrice = null,
  initialVariantId = null,
  sizeTable = null,
}) {
  const canvasElRef = useRef(null);
  const viewportRef = useRef(null);
  const restoredRef = useRef(false);
  const autoFitRef = useRef(false);

  const [sheetLengthFt, setSheetLengthFt] = useState(initialSheetFt || 2);
  const [material, setMaterial] = useState(
    materialFromFilm(initialFilm) ?? MATERIALS[0],
  );
  const [items, setItems] = useState([]);
  const [library, setLibrary] = useState([]);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [saveStatus, setSaveStatus] = useState(null);
  const [namesNumbersOpen, setNamesNumbersOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [autoBuilderOpen, setAutoBuilderOpen] = useState(false);
  const [optionsDismissed, setOptionsDismissed] = useState(false);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toolMode, setToolMode] = useState("select");
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  // Shown once per visit on arrival. Once dismissed it stays dismissed, even if
  // the customer later clears the sheet back to empty.
  const [startModalOpen, setStartModalOpen] = useState(true);
  const [recolorTarget, setRecolorTarget] = useState(null);
  const [busyOp, setBusyOp] = useState(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);

  // Looked up by the current sheet length so the price badge and checkout
  // re-price the sheet as the customer changes size in the editor, instead
  // of staying stuck on whatever size was selected on the PDP before the
  // "Build Your Own Gang Sheet" link was clicked.
  const sizeByFt = useMemo(() => {
    const map = new Map();
    for (const entry of sizeTable || []) {
      if (entry?.ft) map.set(entry.ft, entry);
    }
    return map;
  }, [sizeTable]);

  const currentSize = sizeByFt.get(sheetLengthFt) ?? null;
  const displayPrice = currentSize?.price || initialPrice;
  const displayVariantId = currentSize?.variantId || initialVariantId;

  const allowOverlaps = settings.allowOverlaps;
  const setAllowOverlaps = useCallback(
    (value) => setSettings((prev) => ({ ...prev, allowOverlaps: value })),
    [],
  );

  const sheetHeightIn = ftToIn(sheetLengthFt);

  const handleItemsChange = useCallback((nextItems) => {
    setItems(nextItems);
  }, []);

  const canvasApi = useFabricCanvas({
    canvasRef: canvasElRef,
    sheetWidthIn: SHEET_WIDTH_IN,
    sheetHeightIn,
    onItemsChange: handleItemsChange,
    showImageBorders: settings.showImageBorders,
    imageSnapping: settings.imageSnapping,
  });

  useEffect(() => {
    if (canvasApi.ready) canvasApi.setToolMode(toolMode);
  }, [canvasApi, toolMode]);

  // Restore a locally-saved draft once the canvas is ready.
  useEffect(() => {
    if (!canvasApi.ready || restoredRef.current) return;
    restoredRef.current = true;
    const draft = restoreDraft(shop);
    if (draft) {
      // An explicit ?ft= from the PDP is the customer's just-made choice, so it
      // wins over whatever length the saved draft happens to carry.
      if (draft.sheetLengthFt && !initialSheetFt) setSheetLengthFt(draft.sheetLengthFt);
      if (draft.canvasJson) {
        canvasApi.importState(draft.canvasJson);
        // Returning to work in progress — don't greet them with the start prompt.
        setStartModalOpen(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasApi.ready]);

  useEffect(() => {
    if (!errorMsg) return undefined;
    const timer = setTimeout(() => setErrorMsg(null), 5000);
    return () => clearTimeout(timer);
  }, [errorMsg]);

  useEffect(() => {
    if (!saveStatus) return undefined;
    const timer = setTimeout(() => setSaveStatus(null), 2500);
    return () => clearTimeout(timer);
  }, [saveStatus]);

  // Delete / duplicate keyboard shortcuts, ignored while typing in a field.
  useEffect(() => {
    function onKeyDown(e) {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if ((e.key === "Delete" || e.key === "Backspace") && canvasApi.hasSelection) {
        e.preventDefault();
        canvasApi.removeSelected();
      } else if (mod && key === "d" && canvasApi.hasSelection) {
        e.preventDefault();
        canvasApi.duplicateSelected();
      } else if (mod && key === "z" && e.shiftKey) {
        e.preventDefault();
        canvasApi.redo();
      } else if (mod && key === "z") {
        e.preventDefault();
        canvasApi.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        canvasApi.redo();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canvasApi]);

  // Uploads land in the left-panel library first; placing them on the sheet
  // is a separate, explicit step (individually, or all at once via Auto Build).
  const handleFilesSelected = useCallback(async (fileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setBusy(true);
    setErrorMsg(null);
    setUploadProgress({ done: 0, total: files.length, current: files[0].name });

    const ingested = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      setUploadProgress({ done: i, total: files.length, current: file.name });
      try {
        // eslint-disable-next-line no-await-in-loop
        const item = await ingestFile(file);
        ingested.push({ ...item, id: makeTempId("img") });
      } catch (err) {
        setErrorMsg(err.message || "Couldn't add that file.");
      }
    }

    setUploadProgress({ done: files.length, total: files.length, current: "" });
    setLibrary((prev) => [...prev, ...ingested]);
    setUploadProgress(null);
    setUploadOpen(false);
    setBusy(false);
  }, []);

  // Artwork handed over from a storefront product page. The PDF stashes the
  // file in IndexedDB and sends the customer here; the app proxy serves this
  // editor from the shop's own domain, so it is the same origin and can read
  // that record. One-shot: the record is cleared once ingested so a refresh
  // doesn't re-add the same file.
  useEffect(() => {
    if (typeof window === "undefined" || !window.indexedDB) return;

    let cancelled = false;
    const req = window.indexedDB.open("fineyst-dtf", 1);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
    };

    req.onsuccess = () => {
      const db = req.result;
      if (cancelled || !db.objectStoreNames.contains("files")) return;

      const tx = db.transaction("files", "readwrite");
      const store = tx.objectStore("files");
      const get = store.get("pending");

      get.onsuccess = () => {
        const rec = get.result;
        if (!rec?.blob || cancelled) return;
        store.delete("pending");

        const file =
          rec.blob instanceof File
            ? rec.blob
            : new File([rec.blob], rec.name || "artwork", {
                type: rec.type || "",
              });
        handleFilesSelected([file]);
      };
    };

    return () => {
      cancelled = true;
    };
  }, [handleFilesSelected]);

  const handlePlaceLibraryItem = useCallback(
    async (item) => {
      setBusy(true);
      // Drop new artwork clear of whatever is already on the sheet — a fixed
      // cascade offset just buried each new image under the previous one.
      const lowestEdge = items.reduce(
        (lowest, placed) => Math.max(lowest, placed.boxYIn + placed.boxHIn),
        0,
      );
      const yIn = items.length === 0 ? MIN_GAP_IN : lowestEdge + MIN_GAP_IN;
      await canvasApi.addItem(item, { xIn: MIN_GAP_IN, yIn });
      setBusy(false);
    },
    [canvasApi, items],
  );

  const handleAutoBuildApply = useCallback(
    async ({ entries, neededFt, gapIn, marginIn }) => {
      setAutoBuilderOpen(false);
      setBusy(true);
      setErrorMsg(null);
      setAllowOverlaps(false);

      // Grow the sheet if the planned layout needs more length than the
      // current selection, so nothing lands outside the printable area.
      const targetFt = Math.max(neededFt, sheetLengthFt);
      if (neededFt > sheetLengthFt) setSheetLengthFt(neededFt);

      await canvasApi.addItems(
        entries.map(({ item, position }) => ({
          item: { ...item, id: makeTempId("auto") },
          position,
        })),
        { sheetHeightIn: ftToIn(targetFt) },
      );

      // The plan only packs the new batch, so it can't know about artwork
      // already on the sheet. Repack everything together — that's what makes
      // an applied layout overlap-free by construction.
      const { usedHeightIn } = canvasApi.tidyCanvas({ gapIn, marginIn });
      const finalFt = Math.max(targetFt, Math.ceil(usedHeightIn / 12) || 1);
      if (finalFt > sheetLengthFt) setSheetLengthFt(finalFt);

      setBusy(false);
    },
    [canvasApi, sheetLengthFt],
  );

  // A chosen template joins the upload gallery *and* lands on the sheet, so
  // it can be re-placed later without re-browsing the catalog.
  const handleAddTemplate = useCallback(
    async (template) => {
      setBusy(true);
      setErrorMsg(null);
      try {
        const item = await ingestImageUrl(template.src, template.label);
        const withId = { ...item, id: makeTempId("tpl") };
        setLibrary((prev) => [...prev, withId]);
        await handlePlaceLibraryItem(withId);
        setUploadOpen(false);
      } catch (err) {
        setErrorMsg(err.message || "Couldn't add that template.");
      } finally {
        setBusy(false);
      }
    },
    [handlePlaceLibraryItem],
  );

  const handleRemoveLibraryItem = useCallback((id) => {
    setLibrary((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleClearLibrary = useCallback(() => setLibrary([]), []);

  const handleNamesNumbersSubmit = useCallback(
    async ({ entries, neededFt, gapIn, marginIn }) => {
      setNamesNumbersOpen(false);
      setBusy(true);
      setAllowOverlaps(false);

      // Same contract as Auto Build: the modal packs only its own tiles, so
      // grow the sheet to fit them and repack everything afterwards rather
      // than dropping the roster on top of artwork already placed.
      const targetFt = Math.max(neededFt, sheetLengthFt);
      if (neededFt > sheetLengthFt) setSheetLengthFt(neededFt);

      await canvasApi.addItems(entries, { sheetHeightIn: ftToIn(targetFt) });

      const { usedHeightIn } = canvasApi.tidyCanvas({ gapIn, marginIn });
      const finalFt = Math.max(targetFt, Math.ceil(usedHeightIn / 12) || 1);
      if (finalFt > sheetLengthFt) setSheetLengthFt(finalFt);

      setBusy(false);
    },
    [canvasApi, sheetLengthFt],
  );

  const handleSave = useCallback(() => {
    const canvasJson = canvasApi.exportState();
    const ok = saveDraft(shop, { canvasJson, sheetLengthFt });
    setSaveStatus(ok ? "Saved to this browser" : "Couldn't save — storage unavailable");
  }, [canvasApi, shop, sheetLengthFt]);

  const handleCheckout = useCallback(async () => {
    if (items.length === 0) return;
    setCheckoutBusy(true);
    setErrorMsg(null);
    try {
      // 1. Export canvas to PNG data URL (96 PPI preview).
      const dataUrl = canvasApi.exportToPng(1);
      if (!dataUrl) throw new Error("Could not export canvas.");

      // 2. Convert to Blob and POST to the upload route.
      const blob = await fetch(dataUrl).then((r) => r.blob());
      const formData = new FormData();
      formData.append("file", blob, "gang-sheet-preview.png");

      const uploadRes = await fetch("/apps/gang-sheet-builder/upload", {
        method: "POST",
        body: formData,
      });
      const uploadData = await uploadRes.json();
      if (!uploadData.success) throw new Error(uploadData.error || "Upload failed.");

      // 3. Parse price — displayPrice may be a formatted string like "$16.99".
      const unitPrice = displayPrice
        ? parseFloat(String(displayPrice).replace(/[^0-9.]/g, "")) || null
        : null;

      // 4. Create the draft order.
      const checkoutRes = await fetch("/apps/gang-sheet-builder/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          variantId: displayVariantId || null,
          sheetFt: sheetLengthFt,
          film: material,
          imageCount: items.length,
          artworkUrl: uploadData.url,
          previewUrl: uploadData.url,
          unitPrice,
          quantity: 1,
        }),
      });
      const checkoutData = await checkoutRes.json();
      if (!checkoutData.ok) throw new Error(checkoutData.message || "Checkout failed.");

      // 5. Redirect to the Shopify draft order invoice page.
      window.location.href = checkoutData.invoiceUrl;
    } catch (err) {
      setErrorMsg(err.message || "Could not proceed to checkout. Please try again.");
      setCheckoutBusy(false);
    }
  }, [canvasApi, items, sheetLengthFt, material, displayVariantId, displayPrice]);

  const handleZoomFit = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    canvasApi.zoomToFit(el.clientWidth - 40);
  }, [canvasApi]);

  // Fit the whole sheet in view on first load instead of defaulting to
  // 100%, which for a multi-foot sheet is far taller than the viewport and
  // buries the empty-state prompt off-screen below the fold.
  useEffect(() => {
    if (!canvasApi.ready || autoFitRef.current) return;
    autoFitRef.current = true;
    requestAnimationFrame(() => handleZoomFit());
  }, [canvasApi.ready, handleZoomFit]);

  const coveragePct = useMemo(
    () => coveragePercent(items, SHEET_WIDTH_IN, sheetHeightIn),
    [items, sheetHeightIn],
  );

  const overlaps = useMemo(
    () => (allowOverlaps ? [] : findOverlaps(items)),
    [items, allowOverlaps],
  );

  const outOfBounds = useMemo(
    () => findOutOfBounds(items, SHEET_WIDTH_IN, sheetHeightIn),
    [items, sheetHeightIn],
  );

  // Selecting a different object re-opens the inspector that a previous
  // "×" dismissed, matching how the panel behaves as a per-selection sheet.
  const selectedId = canvasApi.selection?.id ?? null;
  useEffect(() => {
    if (selectedId) setOptionsDismissed(false);
  }, [selectedId]);

  const handleDuplicateById = useCallback(
    (id) => {
      canvasApi.selectById(id);
      canvasApi.duplicateSelected();
    },
    [canvasApi],
  );

  // Length the artwork actually reaches, so the issue panel can offer a
  // one-click sheet that fits instead of only re-packing.
  const suggestedFt = useMemo(() => {
    if (items.length === 0) return null;
    const lowestIn = items.reduce((low, item) => Math.max(low, item.boxYIn + item.boxHIn), 0);
    const needFt = Math.ceil(lowestIn / 12);
    return needFt > sheetLengthFt ? Math.min(20, needFt) : null;
  }, [items, sheetLengthFt]);

  const handleRemoveBg = useCallback(() => {
    const element = canvasApi.getSelectionElement();
    if (!element) return;
    setBusyOp("removeBg");
    // Yield a frame so the button's "Working…" label paints before the
    // synchronous pixel pass blocks the main thread.
    requestAnimationFrame(async () => {
      const result = removeBackground(element);
      if (!result) {
        setErrorMsg("Couldn't find a flat background to remove on this image.");
      } else {
        await canvasApi.applyProcessedImage(result);
      }
      setBusyOp(null);
    });
  }, [canvasApi]);

  const handleOpenRecolor = useCallback(() => {
    const element = canvasApi.getSelectionElement();
    if (!element) {
      setErrorMsg("Recoloring only works on raster artwork (PNG, JPG, PDF).");
      return;
    }
    setRecolorTarget({ element, label: canvasApi.selection?.label ?? "Artwork" });
  }, [canvasApi]);

  const handleApplyRecolor = useCallback(
    async (result) => {
      setRecolorTarget(null);
      if (result) await canvasApi.applyProcessedImage(result);
    },
    [canvasApi],
  );

  const handleClearCanvas = useCallback(() => {
    setClearConfirmOpen(false);
    canvasApi.clearAll();
  }, [canvasApi]);

  const handleTidy = useCallback(() => {
    setAllowOverlaps(false);
    const { usedHeightIn } = canvasApi.tidyCanvas({
      gapIn: settings.imageMarginIn,
      marginIn: settings.canvasMarginIn,
    });
    // Repacking can need more length than the current sheet; grow rather than
    // squashing artwork back inside, which would reintroduce overlaps.
    const needFt = Math.ceil(usedHeightIn / 12) || 1;
    if (needFt > sheetLengthFt) setSheetLengthFt(needFt);
  }, [canvasApi, sheetLengthFt, settings, setAllowOverlaps]);

  return (
    <div className="gsb-root">
      <header className="gsb-topbar">
        <div className="gsb-topbar-title">
          {/* Without this the customer has no way back to the PDP they came
              from — the builder fills the whole storefront page. */}
          <a className="gsb-back-link" href="/products/build-your-own-gang-sheet">
            <Icon name="back" />
            Back
          </a>
          <span className="gsb-topbar-eyebrow">Gang Sheet Builder</span>
          {displayPrice && (
            <span
              className="gsb-topbar-price"
              data-variant-id={displayVariantId || undefined}
            >
              {displayPrice}
              <em>{sheetLengthFt} ft selected</em>
            </span>
          )}
        </div>
        <div className="gsb-topbar-controls">
          <div className="gsb-topbar-field">
            <span>Size</span>
            <SheetSizeControl valueFt={sheetLengthFt} onChange={setSheetLengthFt} />
          </div>
          <label className="gsb-topbar-field">
            <span>Type</span>
            <select
              className="gsb-select"
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
            >
              {MATERIALS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>

          <div className="gsb-tool-cluster">
            <button
              type="button"
              className={`gsb-mode-btn${toolMode === "select" ? " gsb-mode-on" : ""}`}
              onClick={() => setToolMode("select")}
              aria-pressed={toolMode === "select"}
              title="Select tool"
            >
              ⬉
            </button>
            <button
              type="button"
              className={`gsb-mode-btn${toolMode === "pan" ? " gsb-mode-on" : ""}`}
              onClick={() => setToolMode("pan")}
              aria-pressed={toolMode === "pan"}
              title="Pan tool"
            >
              ✋
            </button>
            <div className="gsb-settings-anchor">
              <button
                type="button"
                className={`gsb-mode-btn${settingsOpen ? " gsb-mode-on" : ""}`}
                onClick={() => setSettingsOpen((open) => !open)}
                aria-expanded={settingsOpen}
                title="Canvas settings"
              >
                ⚙
              </button>
              {settingsOpen && (
                <SettingsPopover
                  settings={settings}
                  onChange={setSettings}
                  onClose={() => setSettingsOpen(false)}
                />
              )}
            </div>
            <button
              type="button"
              className="gsb-mode-btn"
              onClick={() => setClearConfirmOpen(true)}
              disabled={items.length === 0}
              title="Clear canvas"
            >
              🧹
            </button>
          </div>
        </div>
      </header>

      <div className="gsb-body">
        <LeftPanel
          onAddImagesClick={() => setUploadOpen(true)}
          onFilesDropped={handleFilesSelected}
          onAutoBuildClick={() => setAutoBuilderOpen(true)}
          onNamesNumbersClick={() => setNamesNumbersOpen(true)}
          onTidyCanvasClick={handleTidy}
          busy={busy}
          hasItems={items.length > 0}
          hasSelection={canvasApi.hasSelection}
          onDuplicateSelected={canvasApi.duplicateSelected}
          onDeleteSelected={canvasApi.removeSelected}
          library={library}
          onPlaceLibraryItem={handlePlaceLibraryItem}
          onRemoveLibraryItem={handleRemoveLibraryItem}
          onClearLibrary={handleClearLibrary}
        />

        {canvasApi.selection && !optionsDismissed && (
          <ImageOptionsPanel
            selection={canvasApi.selection}
            onClose={() => setOptionsDismissed(true)}
            onRemove={canvasApi.removeSelected}
            onResize={canvasApi.setSelectionSize}
            onDuplicate={canvasApi.duplicateSelected}
            onAutoTrim={canvasApi.autoTrimSelected}
            onRotate={canvasApi.rotateSelected}
            onFlip={canvasApi.flipSelected}
            onCenter={canvasApi.centerSelected}
            onReset={canvasApi.resetSelected}
            onRemoveBg={handleRemoveBg}
            onRecolor={handleOpenRecolor}
            trimAvailable={canvasApi.selection.kind === "image"}
            pixelOpsAvailable={canvasApi.selection.kind === "image"}
            busyOp={busyOp}
          />
        )}

        <CanvasArea
          canvasElRef={canvasElRef}
          containerRef={viewportRef}
          sheetWidthIn={SHEET_WIDTH_IN}
          sheetHeightIn={sheetHeightIn}
          zoomPct={canvasApi.zoomPct}
          onZoomIn={canvasApi.zoomIn}
          onZoomOut={canvasApi.zoomOut}
          onZoomReset={canvasApi.zoomReset}
          onZoomFit={handleZoomFit}
          isEmpty={items.length === 0}
          selection={canvasApi.selection}
          onDuplicateSelected={canvasApi.duplicateSelected}
          onDeleteSelected={canvasApi.removeSelected}
          onUndo={canvasApi.undo}
          onRedo={canvasApi.redo}
          canUndo={canvasApi.canUndo}
          canRedo={canvasApi.canRedo}
          toolMode={toolMode}
        />

        <RightPanel
          items={items}
          selectedId={selectedId}
          sheetLengthFt={sheetLengthFt}
          material={material}
          coveragePct={coveragePct}
          onSave={handleSave}
          saveStatus={saveStatus}
          onSelectItem={canvasApi.selectById}
          onRemoveItem={canvasApi.removeById}
          onDuplicateItem={handleDuplicateById}
          onCheckout={handleCheckout}
          checkoutBusy={checkoutBusy}
        />
      </div>

      <IssuePanel
        overlaps={overlaps}
        outOfBounds={outOfBounds}
        onTidy={handleTidy}
        onAllowOverlaps={() => setAllowOverlaps(true)}
        suggestedFt={suggestedFt}
        onGrowSheet={setSheetLengthFt}
      />

      {errorMsg && <div className="gsb-toast gsb-toast-error">{errorMsg}</div>}

      {startModalOpen && items.length === 0 && (
        <StartModal
          onClose={() => setStartModalOpen(false)}
          onManualBuild={() => setUploadOpen(true)}
          onAutoBuild={() =>
            library.length > 0 ? setAutoBuilderOpen(true) : setUploadOpen(true)
          }
          onNamesNumbers={() => setNamesNumbersOpen(true)}
        />
      )}

      {clearConfirmOpen && (
        <ConfirmModal
          title="Clear Canvas?"
          body="This will remove all images from the canvas. Your uploaded images will remain in the gallery."
          confirmLabel="Clear Canvas"
          destructive
          onConfirm={handleClearCanvas}
          onCancel={() => setClearConfirmOpen(false)}
        />
      )}

      {recolorTarget && (
        <RecolorModal
          element={recolorTarget.element}
          label={recolorTarget.label}
          onApply={handleApplyRecolor}
          onCancel={() => setRecolorTarget(null)}
        />
      )}

      {uploadOpen && (
        <UploadModal
          onClose={() => setUploadOpen(false)}
          onFiles={handleFilesSelected}
          progress={uploadProgress}
          onAddTemplate={handleAddTemplate}
          busy={busy}
        />
      )}

      {autoBuilderOpen && (
        <AutoBuilderModal
          library={library}
          sheetWidthIn={SHEET_WIDTH_IN}
          onCancel={() => setAutoBuilderOpen(false)}
          onApply={handleAutoBuildApply}
          onAddMore={() => {
            setAutoBuilderOpen(false);
            setUploadOpen(true);
          }}
        />
      )}

      {namesNumbersOpen && (
        <NamesNumbersModal
          sheetWidthIn={SHEET_WIDTH_IN}
          onClose={() => setNamesNumbersOpen(false)}
          onSubmit={handleNamesNumbersSubmit}
          busy={busy}
        />
      )}
    </div>
  );
}
