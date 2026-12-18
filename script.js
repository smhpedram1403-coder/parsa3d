import * as THREE from "three";
import { applyLanguage, formatLocalizedDate, getLang, t } from "./js/i18n.js";
import {
  deleteProjectRecord,
  getAllProjects,
  getProject,
  getSetting,
  openDatabase,
  renameProjectRecord,
  saveProjectRecord,
  setSetting
} from "./js/db.js";
import {
  exportAsGLB,
  exportAsGLTF,
  exportAsOBJ,
  exportAsPNG,
  importModelFromFile
} from "./js/exporters.js";
import { StudioSceneEngine } from "./js/scene.js";

let engine = null;
let currentProject = null;
let autoSaveTimer = null;
let pendingModalAction = null;
let pendingDeleteId = null;

// DOM Helpers
const $ = (id) => document.getElementById(id);

function showToast(message, type = "info") {
  const container = $("toastContainer");
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3200);
}

function getEyeIconSvg(visible) {
  if (visible) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22"/></svg>`;
}

function getLockIconSvg(locked) {
  if (locked) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
}

// Auto-save & Persistence
function scheduleAutoSave(captureThumb = true) {
  if (!currentProject || !engine) return;
  $("saveStateLabel").textContent = t("savingNow");
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    persistCurrentProject(false, captureThumb);
  }, 900);
}

async function persistCurrentProject(showNotification = false, captureThumb = true) {
  if (!currentProject || !engine) return;
  clearTimeout(autoSaveTimer);

  const sceneState = engine.serializeSceneState();
  const thumbnail = captureThumb ? engine.captureThumbnail() : currentProject.thumbnail;

  currentProject = await saveProjectRecord({
    ...currentProject,
    name: $("projectNameInput").value.trim() || currentProject.name || t("defaultProjectName"),
    objectCount: sceneState.objects.length,
    sceneState,
    thumbnail
  });

  await setSetting("activeProjectId", currentProject.id);
  $("saveStateLabel").textContent = t("savedLocally");
  $("mobileProjectName").textContent = currentProject.name;

  if (showNotification) {
    showToast(t("toastSaved"), "success");
  }
}

function createStarterSceneState() {
  return {
    objects: [
      {
        id: "starter_pedestal",
        name: getLang() === "fa" ? "پایه استودیو" : "Studio Pedestal",
        kind: "mesh",
        shapeType: "cylinder",
        visible: true,
        locked: false,
        position: [0, 0.25, 0],
        rotation: [0, 0, 0],
        scale: [2.2, 0.3, 2.2],
        materialType: "matte",
        color: "#1e293b",
        opacity: 1,
        glossiness: 0.3,
        metalness: 0.1,
        wireframe: false
      },
      {
        id: "starter_cube",
        name: getLang() === "fa" ? "مکعب مرکزی" : "Hero Cube",
        kind: "mesh",
        shapeType: "cube",
        visible: true,
        locked: false,
        position: [-0.85, 1.2, 0],
        rotation: [0, 0.45, 0],
        scale: [0.9, 0.9, 0.9],
        materialType: "metallic",
        color: "#3b82f6",
        opacity: 1,
        glossiness: 0.85,
        metalness: 0.88,
        wireframe: false
      },
      {
        id: "starter_torus",
        name: getLang() === "fa" ? "حلقه بنفش" : "Accent Torus",
        kind: "mesh",
        shapeType: "torus",
        visible: true,
        locked: false,
        position: [0.95, 1.35, 0.15],
        rotation: [0.35, -0.4, 0],
        scale: [0.85, 0.85, 0.85],
        materialType: "plastic",
        color: "#8b5cf6",
        opacity: 1,
        glossiness: 0.8,
        metalness: 0.2,
        wireframe: false
      }
    ],
    lights: [],
    environment: {
      bgColor: "#0f1526",
      ambientIntensity: 0.7,
      keyIntensity: 1.8,
      keyAngle: 45
    },
    helpers: {
      grid: true,
      axes: true,
      lights: true
    },
    camera: {
      position: [5.5, 4.2, 6.2],
      target: [0, 0.8, 0]
    }
  };
}

async function createAndLoadProject(name, empty = false) {
  const id = `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const state = empty
    ? {
        objects: [],
        lights: [],
        environment: { bgColor: "#0f1526", ambientIntensity: 0.7, keyIntensity: 1.8, keyAngle: 45 },
        helpers: { grid: true, axes: true, lights: true },
        camera: { position: [6, 5, 7], target: [0, 0.6, 0] }
      }
    : createStarterSceneState();

  engine.loadSceneState(state);
  const thumb = engine.captureThumbnail();

  currentProject = await saveProjectRecord({
    id,
    name: name || t("defaultProjectName"),
    objectCount: state.objects.length,
    sceneState: state,
    thumbnail: thumb
  });

  await setSetting("activeProjectId", currentProject.id);
  $("projectNameInput").value = currentProject.name;
  $("mobileProjectName").textContent = currentProject.name;
  $("saveStateLabel").textContent = t("savedLocally");
  refreshOutliner();
}

async function openProjectById(id) {
  const proj = await getProject(id);
  if (!proj) return;
  currentProject = proj;
  $("projectNameInput").value = proj.name;
  $("mobileProjectName").textContent = proj.name;
  engine.loadSceneState(proj.sceneState);
  await setSetting("activeProjectId", proj.id);
  $("saveStateLabel").textContent = t("savedLocally");
  refreshOutliner();
  switchView("studio");
  showToast(t("toastLoaded"), "success");
}

// View Navigation
function switchView(viewName) {
  const studioView = $("studioView");
  const projectsView = $("projectsView");
  const navStudio = $("navStudioBtn");
  const navProjects = $("navProjectsBtn");

  if (viewName === "projects") {
    persistCurrentProject(false, true);
    studioView.classList.add("hidden");
    projectsView.classList.remove("hidden");
    navStudio.classList.remove("active");
    navProjects.classList.add("active");
    renderProjectsGrid();
  } else {
    projectsView.classList.add("hidden");
    studioView.classList.remove("hidden");
    navProjects.classList.remove("active");
    navStudio.classList.add("active");
    engine?.resize();
  }
}

async function renderProjectsGrid() {
  const grid = $("projectsGrid");
  const emptyBox = $("projectsEmpty");
  const projects = await getAllProjects();

  grid.innerHTML = "";
  if (projects.length === 0) {
    emptyBox.classList.remove("hidden");
    return;
  }
  emptyBox.classList.add("hidden");

  projects.forEach((proj) => {
    const card = document.createElement("article");
    card.className = "project-card";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "project-thumb-wrap";
    thumbWrap.addEventListener("click", () => openProjectById(proj.id));
    if (proj.thumbnail) {
      const img = document.createElement("img");
      img.src = proj.thumbnail;
      img.alt = proj.name;
      thumbWrap.appendChild(img);
    } else {
      const ph = document.createElement("div");
      ph.className = "project-thumb-placeholder";
      ph.textContent = t("noPreview");
      thumbWrap.appendChild(ph);
    }

    const body = document.createElement("div");
    body.className = "project-card-body";

    const title = document.createElement("h3");
    title.className = "project-card-title";
    title.textContent = proj.name;
    title.addEventListener("click", () => openProjectById(proj.id));

    const meta = document.createElement("div");
    meta.className = "project-card-meta";
    const countVal = proj.objectCount ?? proj.sceneState?.objects?.length ?? 0;
    meta.innerHTML = `<span>${countVal} ${t("objectsCountUnit")}</span><span>·</span><span>${t("lastEditedPrefix")} ${formatLocalizedDate(proj.updatedAt)}</span>`;

    const actions = document.createElement("div");
    actions.className = "project-card-actions";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "primary-btn";
    openBtn.textContent = t("openProjectBtn");
    openBtn.addEventListener("click", () => openProjectById(proj.id));

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "secondary-btn";
    renameBtn.textContent = t("renameBtn");
    renameBtn.addEventListener("click", () => openProjectModal("rename", proj));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "secondary-btn";
    delBtn.textContent = t("deleteBtn");
    delBtn.addEventListener("click", () => openDeleteModal(proj));

    actions.append(openBtn, renameBtn, delBtn);
    body.append(title, meta, actions);
    card.append(thumbWrap, body);
    grid.appendChild(card);
  });
}

// Outliner & Inspector Sync
function refreshOutliner() {
  if (!engine) return;
  const list = $("sceneOutliner");
  const entities = engine.getOutlinerEntities();
  $("objectCountText").textContent = String(entities.length);
  list.innerHTML = "";

  entities.forEach((entity) => {
    const id = entity.userData.id;
    const isSelected = engine.selectedIds.includes(id);

    const li = document.createElement("li");
    li.className = `outliner-item${isSelected ? " selected" : ""}`;

    const kindLabel =
      entity.userData.kind === "light"
        ? t("typeLight")
        : entity.userData.kind === "group"
        ? t("typeGroup")
        : t("typeMesh");

    const nameSpan = document.createElement("span");
    nameSpan.className = "outliner-name";
    nameSpan.innerHTML = `<span class="outliner-type">[${kindLabel}]</span>${escapeHtml(entity.name || "Object")}`;

    li.addEventListener("click", (e) => {
      if (e.target.closest(".outliner-icon-btn")) return;
      engine.selectObject(id, e.shiftKey || engine.multiSelectMode);
    });

    const actions = document.createElement("div");
    actions.className = "outliner-actions";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.className = `outliner-icon-btn${entity.visible ? "" : " is-off"}`;
    visBtn.innerHTML = getEyeIconSvg(entity.visible);
    visBtn.addEventListener("click", () => {
      entity.visible = !entity.visible;
      engine.syncLightHelpers();
      engine.pushHistory();
      engine.requestRender();
      refreshOutliner();
      syncInspector();
      scheduleAutoSave();
    });

    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.className = `outliner-icon-btn${entity.userData.locked ? " is-off" : ""}`;
    lockBtn.innerHTML = getLockIconSvg(entity.userData.locked);
    lockBtn.addEventListener("click", () => {
      entity.userData.locked = !entity.userData.locked;
      engine.refreshSelectionGizmo();
      engine.pushHistory();
      engine.requestRender();
      refreshOutliner();
      syncInspector();
      scheduleAutoSave();
    });

    actions.append(visBtn, lockBtn);
    li.append(nameSpan, actions);
    list.appendChild(li);
  });
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function syncInspector() {
  if (!engine) return;
  const selected = engine.getSelectedObjects();
  const emptyBox = $("inspectorEmpty");
  const multiBox = $("inspectorMulti");
  const detailsBox = $("inspectorDetails");

  if (selected.length === 0) {
    emptyBox.classList.remove("hidden");
    multiBox.classList.add("hidden");
    detailsBox.classList.add("hidden");
    return;
  }

  if (selected.length > 1) {
    emptyBox.classList.add("hidden");
    multiBox.classList.remove("hidden");
    detailsBox.classList.add("hidden");
    $("multiCountLabel").textContent = `${selected.length} ${t("multiCountMsg")}`;
    return;
  }

  emptyBox.classList.add("hidden");
  multiBox.classList.add("hidden");
  detailsBox.classList.remove("hidden");

  const obj = selected[0];
  const isLight = obj.userData.kind === "light";

  $("propName").value = obj.name || "";
  $("btnPropVisible").innerHTML = getEyeIconSvg(obj.visible);
  $("btnPropLock").innerHTML = getLockIconSvg(Boolean(obj.userData.locked));

  $("posX").value = obj.position.x.toFixed(2);
  $("posY").value = obj.position.y.toFixed(2);
  $("posZ").value = obj.position.z.toFixed(2);

  $("rotationSection").classList.toggle("hidden", isLight);
  $("scaleSection").classList.toggle("hidden", isLight);
  $("materialSection").classList.toggle("hidden", isLight);
  $("lightSection").classList.toggle("hidden", !isLight);

  if (isLight) {
    $("lightColor").value = obj.userData.color || "#" + obj.color.getHexString();
    $("lightIntensity").value = obj.intensity;
    $("lightIntensityVal").textContent = obj.intensity.toFixed(1);
  } else {
    $("rotX").value = Math.round(THREE.MathUtils.radToDeg(obj.rotation.x));
    $("rotY").value = Math.round(THREE.MathUtils.radToDeg(obj.rotation.y));
    $("rotZ").value = Math.round(THREE.MathUtils.radToDeg(obj.rotation.z));

    $("scaleX").value = obj.scale.x.toFixed(2);
    $("scaleY").value = obj.scale.y.toFixed(2);
    $("scaleZ").value = obj.scale.z.toFixed(2);

    const sampleMesh = obj.isMesh ? obj : obj.children.find((c) => c.isMesh);
    const matData = sampleMesh ? sampleMesh.userData : obj.userData;

    $("propColor").value = matData.color || "#3b82f6";
    $("propMaterialType").value = matData.materialType || "standard";

    const op = matData.opacity ?? 1;
    $("propOpacity").value = op;
    $("propOpacityVal").textContent = `${Math.round(op * 100)}%`;

    const gl = matData.glossiness ?? 0.65;
    $("propGlossiness").value = gl;
    $("propGlossinessVal").textContent = `${Math.round(gl * 100)}%`;

    const mt = matData.metalness ?? 0.2;
    $("propMetalness").value = mt;
    $("propMetalnessVal").textContent = `${Math.round(mt * 100)}%`;

    $("propWireframe").checked = Boolean(matData.wireframe);
  }
}

function syncEnvironmentControls() {
  if (!engine) return;
  $("envBgColor").value = engine.bgColor;
  $("ambientIntensity").value = engine.ambientLight.intensity;
  $("ambientVal").textContent = engine.ambientLight.intensity.toFixed(2);
  $("keyLightIntensity").value = engine.keyLight.intensity;
  $("keyLightVal").textContent = engine.keyLight.intensity.toFixed(1);
  $("keyLightAngle").value = engine.keyLightAngle;
  $("keyLightAngleVal").textContent = `${engine.keyLightAngle}°`;

  $("btnToggleGrid").classList.toggle("active", engine.gridHelper.visible);
  $("btnToggleAxes").classList.toggle("active", engine.axesHelper.visible);
  $("btnToggleLightHelpers").classList.toggle("active", engine.showLightHelpers);
}

// Modals
function openProjectModal(mode, targetProject = null) {
  pendingModalAction = { mode, targetProject };
  const modal = $("projectModal");
  const titleEl = $("projectModalTitle");
  const input = $("modalProjectNameInput");

  if (mode === "new") {
    titleEl.textContent = t("newProjectTitle");
    input.value = t("defaultProjectName");
  } else if (mode === "rename" && targetProject) {
    titleEl.textContent = t("renameProjectTitle");
    input.value = targetProject.name;
  } else {
    titleEl.textContent = t("saveProjectTitle");
    input.value = $("projectNameInput").value || t("defaultProjectName");
  }

  modal.classList.remove("hidden");
  input.focus();
  input.select();
}

function closeProjectModal() {
  $("projectModal").classList.add("hidden");
  pendingModalAction = null;
}

function openDeleteModal(proj) {
  pendingDeleteId = proj.id;
  $("deleteModalText").textContent = `${t("deletePromptPrefix")} «${proj.name}» ${t("deletePromptSuffix")}`;
  $("deleteModal").classList.remove("hidden");
}

function closeDeleteModal() {
  $("deleteModal").classList.add("hidden");
  pendingDeleteId = null;
}

function setActiveTransformButton(mode) {
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-mode") === mode);
  });
}

function bindUIEvents() {
  // Navigation
  $("navStudioBtn").addEventListener("click", () => switchView("studio"));
  $("navProjectsBtn").addEventListener("click", () => switchView("projects"));
  $("btnBackToStudio").addEventListener("click", () => switchView("studio"));
  $("btnNewProject").addEventListener("click", () => openProjectModal("new"));
  $("btnCreateProjectFromList").addEventListener("click", () => openProjectModal("new"));

  // Language switch
  $("btnToggleLang").addEventListener("click", async () => {
    const next = getLang() === "fa" ? "en" : "fa";
    applyLanguage(next);
    await setSetting("language", next);
    refreshOutliner();
    syncInspector();
    if (!$("projectsView").classList.contains("hidden")) {
      renderProjectsGrid();
    }
  });

  // Top save button
  $("btnSaveProject").addEventListener("click", async () => {
    await persistCurrentProject(true, true);
  });

  // Inline project name change
  $("projectNameInput").addEventListener("change", async () => {
    if (!currentProject) return;
    currentProject.name = $("projectNameInput").value.trim() || t("defaultProjectName");
    await persistCurrentProject(true, false);
  });

  // Shape creation buttons
  document.querySelectorAll("[data-add-shape]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const shape = btn.getAttribute("data-add-shape");
      const label = btn.querySelector("span")?.textContent || shape;
      engine.addShape(shape, label);
      refreshOutliner();
      syncInspector();
    });
  });

  // Edit mode buttons
  document.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-mode");
      engine.setTransformMode(mode);
      setActiveTransformButton(mode);
    });
  });

  $("toolDuplicate").addEventListener("click", () => {
    engine.duplicateSelected();
    refreshOutliner();
    syncInspector();
  });

  $("toolDelete").addEventListener("click", () => {
    engine.deleteSelected();
    refreshOutliner();
    syncInspector();
  });

  $("btnMultiSelectMode").addEventListener("click", (e) => {
    const next = !engine.multiSelectMode;
    engine.setMultiSelectMode(next);
    e.currentTarget.classList.toggle("active", next);
  });

  const handleGroup = () => {
    const ok = engine.groupSelected(t("groupDefaultName"));
    if (!ok) {
      showToast(t("toastGroupNeedTwo"), "error");
      return;
    }
    refreshOutliner();
    syncInspector();
  };
  $("btnGroupObjects").addEventListener("click", handleGroup);
  $("btnMultiGroup").addEventListener("click", handleGroup);

  $("btnUngroupObjects").addEventListener("click", () => {
    engine.ungroupSelected();
    refreshOutliner();
    syncInspector();
  });

  $("btnMultiDuplicate").addEventListener("click", () => {
    engine.duplicateSelected();
    refreshOutliner();
    syncInspector();
  });

  $("btnMultiDelete").addEventListener("click", () => {
    engine.deleteSelected();
    refreshOutliner();
    syncInspector();
  });

  // Undo / Redo
  $("btnUndo").addEventListener("click", () => {
    engine.undo();
    refreshOutliner();
    syncInspector();
  });
  $("btnRedo").addEventListener("click", () => {
    engine.redo();
    refreshOutliner();
    syncInspector();
  });

  // Environment & Lighting
  $("envBgColor").addEventListener("input", (e) => {
    engine.setEnvironmentSettings({ bgColor: e.target.value });
  });
  $("envBgColor").addEventListener("change", () => {
    engine.pushHistory();
    scheduleAutoSave();
  });

  $("ambientIntensity").addEventListener("input", (e) => {
    const val = Number(e.target.value);
    $("ambientVal").textContent = val.toFixed(2);
    engine.setEnvironmentSettings({ ambientIntensity: val });
  });
  $("ambientIntensity").addEventListener("change", () => {
    engine.pushHistory();
    scheduleAutoSave();
  });

  $("keyLightIntensity").addEventListener("input", (e) => {
    const val = Number(e.target.value);
    $("keyLightVal").textContent = val.toFixed(1);
    engine.setEnvironmentSettings({ keyIntensity: val });
  });
  $("keyLightIntensity").addEventListener("change", () => {
    engine.pushHistory();
    scheduleAutoSave();
  });

  $("keyLightAngle").addEventListener("input", (e) => {
    const val = Number(e.target.value);
    $("keyLightAngleVal").textContent = `${val}°`;
    engine.setEnvironmentSettings({ keyAngle: val });
  });
  $("keyLightAngle").addEventListener("change", () => {
    engine.pushHistory();
    scheduleAutoSave();
  });

  $("btnAddPointLight").addEventListener("click", () => {
    engine.addCustomLight("point", t("pointLightName"));
    refreshOutliner();
    syncInspector();
  });

  $("btnAddDirLight").addEventListener("click", () => {
    engine.addCustomLight("directional", t("dirLightName"));
    refreshOutliner();
    syncInspector();
  });

  // Helpers
  $("btnToggleGrid").addEventListener("click", (e) => {
    const next = !engine.gridHelper.visible;
    engine.setHelpersVisibility({ grid: next });
    e.currentTarget.classList.toggle("active", next);
    scheduleAutoSave(false);
  });

  $("btnToggleAxes").addEventListener("click", (e) => {
    const next = !engine.axesHelper.visible;
    engine.setHelpersVisibility({ axes: next });
    e.currentTarget.classList.toggle("active", next);
    scheduleAutoSave(false);
  });

  $("btnToggleLightHelpers").addEventListener("click", (e) => {
    const next = !engine.showLightHelpers;
    engine.setHelpersVisibility({ lights: next });
    e.currentTarget.classList.toggle("active", next);
    scheduleAutoSave(false);
  });

  // Camera presets
  document.querySelectorAll("[data-cam]").forEach((btn) => {
    btn.addEventListener("click", () => {
      engine.setCameraPreset(btn.getAttribute("data-cam"));
    });
  });
  $("btnZoomIn").addEventListener("click", () => engine.zoomStep(0.8));
  $("btnZoomOut").addEventListener("click", () => engine.zoomStep(1.25));
  $("btnFocusSelected").addEventListener("click", () => engine.focusSelected());

  // Inspector bindings
  $("propName").addEventListener("change", (e) => {
    const sel = engine.getSelectedObjects()[0];
    if (!sel) return;
    sel.name = e.target.value.trim() || sel.name;
    engine.pushHistory();
    refreshOutliner();
    scheduleAutoSave();
  });

  $("btnPropVisible").addEventListener("click", () => {
    const sel = engine.getSelectedObjects()[0];
    if (!sel) return;
    sel.visible = !sel.visible;
    engine.syncLightHelpers();
    engine.pushHistory();
    engine.requestRender();
    refreshOutliner();
    syncInspector();
    scheduleAutoSave();
  });

  $("btnPropLock").addEventListener("click", () => {
    const sel = engine.getSelectedObjects()[0];
    if (!sel) return;
    sel.userData.locked = !sel.userData.locked;
    engine.refreshSelectionGizmo();
    engine.pushHistory();
    engine.requestRender();
    refreshOutliner();
    syncInspector();
    scheduleAutoSave();
  });

  // Position, Rotation, Scale manual inputs
  const bindTransformInputs = () => {
    const updateVec = () => {
      const sel = engine.getSelectedObjects()[0];
      if (!sel || sel.userData.locked) return;
      sel.position.set(
        Number($("posX").value) || 0,
        Number($("posY").value) || 0,
        Number($("posZ").value) || 0
      );
      if (sel.userData.kind !== "light") {
        sel.rotation.set(
          THREE.MathUtils.degToRad(Number($("rotX").value) || 0),
          THREE.MathUtils.degToRad(Number($("rotY").value) || 0),
          THREE.MathUtils.degToRad(Number($("rotZ").value) || 0)
        );
        sel.scale.set(
          Math.max(0.05, Number($("scaleX").value) || 1),
          Math.max(0.05, Number($("scaleY").value) || 1),
          Math.max(0.05, Number($("scaleZ").value) || 1)
        );
      }
      engine.syncLightHelpers();
      engine.updateSelectionBoxes();
      engine.requestRender();
    };

    ["posX", "posY", "posZ", "rotX", "rotY", "rotZ", "scaleX", "scaleY", "scaleZ"].forEach((id) => {
      $(id).addEventListener("input", updateVec);
      $(id).addEventListener("change", () => {
        updateVec();
        engine.pushHistory();
        scheduleAutoSave();
      });
    });
  };
  bindTransformInputs();

  // Material controls
  const applyMat = (commitHistory = false) => {
    const sel = engine.getSelectedObjects()[0];
    if (!sel || sel.userData.kind === "light") return;
    const op = Number($("propOpacity").value);
    const gl = Number($("propGlossiness").value);
    const mt = Number($("propMetalness").value);

    $("propOpacityVal").textContent = `${Math.round(op * 100)}%`;
    $("propGlossinessVal").textContent = `${Math.round(gl * 100)}%`;
    $("propMetalnessVal").textContent = `${Math.round(mt * 100)}%`;

    engine.applyMaterialToEntity(sel, {
      color: $("propColor").value,
      materialType: $("propMaterialType").value,
      opacity: op,
      glossiness: gl,
      metalness: mt,
      wireframe: $("propWireframe").checked
    });

    if (commitHistory) {
      engine.pushHistory();
      scheduleAutoSave();
    }
  };

  ["propColor", "propOpacity", "propGlossiness", "propMetalness"].forEach((id) => {
    $(id).addEventListener("input", () => applyMat(false));
    $(id).addEventListener("change", () => applyMat(true));
  });
  $("propMaterialType").addEventListener("change", () => applyMat(true));
  $("propWireframe").addEventListener("change", () => applyMat(true));

  // Custom Light inspector controls
  const updateLightProps = (commit = false) => {
    const sel = engine.getSelectedObjects()[0];
    if (!sel || sel.userData.kind !== "light") return;
    const colorHex = $("lightColor").value;
    const intensity = Number($("lightIntensity").value);
    $("lightIntensityVal").textContent = intensity.toFixed(1);
    sel.color.set(colorHex);
    sel.intensity = intensity;
    sel.userData.color = colorHex;
    sel.userData.intensity = intensity;
    engine.syncLightHelpers();
    engine.requestRender();
    if (commit) {
      engine.pushHistory();
      scheduleAutoSave();
    }
  };
  $("lightColor").addEventListener("input", () => updateLightProps(false));
  $("lightColor").addEventListener("change", () => updateLightProps(true));
  $("lightIntensity").addEventListener("input", () => updateLightProps(false));
  $("lightIntensity").addEventListener("change", () => updateLightProps(true));

  // Project Modal actions
  $("modalProjectNameInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("projectModalConfirm").click();
    } else if (e.key === "Escape") {
      closeProjectModal();
    }
  });
  $("projectModalCancel").addEventListener("click", closeProjectModal);
  $("projectModalConfirm").addEventListener("click", async () => {
    const name = $("modalProjectNameInput").value.trim() || t("defaultProjectName");
    if (!pendingModalAction) return;
    const { mode, targetProject } = pendingModalAction;

    if (mode === "new") {
      await persistCurrentProject(false, true);
      await createAndLoadProject(name, false);
      switchView("studio");
      showToast(t("toastCreated"), "success");
    } else if (mode === "rename" && targetProject) {
      await renameProjectRecord(targetProject.id, name);
      if (currentProject && currentProject.id === targetProject.id) {
        currentProject.name = name;
        $("projectNameInput").value = name;
        $("mobileProjectName").textContent = name;
      }
      renderProjectsGrid();
      showToast(t("toastRenamed"), "success");
    } else {
      $("projectNameInput").value = name;
      await persistCurrentProject(true, true);
    }
    closeProjectModal();
  });

  // Delete Modal actions
  $("deleteModalCancel").addEventListener("click", closeDeleteModal);
  $("deleteModalConfirm").addEventListener("click", async () => {
    if (!pendingDeleteId) return;
    const deletedId = pendingDeleteId;
    await deleteProjectRecord(deletedId);
    closeDeleteModal();

    if (currentProject && currentProject.id === deletedId) {
      const remaining = await getAllProjects();
      if (remaining.length > 0) {
        await openProjectById(remaining[0].id);
      } else {
        await createAndLoadProject(t("starterProjectName"), false);
      }
    }
    renderProjectsGrid();
    showToast(t("toastDeleted"), "success");
  });

  // Export Modal
  $("btnExportModal").addEventListener("click", () => $("exportModal").classList.remove("hidden"));
  $("exportModalClose").addEventListener("click", () => $("exportModal").classList.add("hidden"));
  document.querySelectorAll("[data-export]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const fmt = btn.getAttribute("data-export");
      const filename = ($("projectNameInput").value.trim() || "model-3d").replace(/\s+/g, "_");
      try {
        if (fmt === "glb") {
          await exportAsGLB(engine.designRoot, filename);
        } else if (fmt === "gltf") {
          await exportAsGLTF(engine.designRoot, filename);
        } else if (fmt === "obj") {
          exportAsOBJ(engine.designRoot, filename);
        } else if (fmt === "png") {
          await exportAsPNG(
            engine.renderer,
            engine.scene,
            engine.camera,
            (v) => engine.toggleAllHelpersForExport(v),
            filename
          );
        }
        $("exportModal").classList.add("hidden");
        showToast(t("toastExported"), "success");
      } catch (err) {
        console.error(err);
      }
    });
  });

  // Import 3D file
  $("btnImportTrigger").addEventListener("click", () => $("importFileInput").click());
  $("importFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const model = await importModelFromFile(file);
      engine.addImportedModel(model);
      refreshOutliner();
      syncInspector();
      showToast(t("toastImported"), "success");
    } catch (err) {
      console.error(err);
      showToast(t("toastImportError"), "error");
    } finally {
      e.target.value = "";
    }
  });

  // Mobile drawers
  $("btnMobileTools").addEventListener("click", () => {
    $("leftToolbar").classList.toggle("open");
    $("rightInspector").classList.remove("open");
  });
  $("btnMobileInspector").addEventListener("click", () => {
    $("rightInspector").classList.toggle("open");
    $("leftToolbar").classList.remove("open");
  });
  $("closeLeftSidebar").addEventListener("click", () => $("leftToolbar").classList.remove("open"));
  $("closeRightSidebar").addEventListener("click", () => $("rightInspector").classList.remove("open"));

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    const isEditingText = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      if (isEditingText) return;
      e.preventDefault();
      if (e.shiftKey) {
        engine.redo();
      } else {
        engine.undo();
      }
      refreshOutliner();
      syncInspector();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      if (isEditingText) return;
      e.preventDefault();
      engine.redo();
      refreshOutliner();
      syncInspector();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      persistCurrentProject(true, true);
      return;
    }

    if (isEditingText) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      engine.duplicateSelected();
      refreshOutliner();
      syncInspector();
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      engine.deleteSelected();
      refreshOutliner();
      syncInspector();
    } else if (e.key.toLowerCase() === "g" || e.key.toLowerCase() === "w") {
      engine.setTransformMode("translate");
      setActiveTransformButton("translate");
    } else if (e.key.toLowerCase() === "r" || e.key.toLowerCase() === "e") {
      engine.setTransformMode("rotate");
      setActiveTransformButton("rotate");
    } else if (e.key.toLowerCase() === "s") {
      engine.setTransformMode("scale");
      setActiveTransformButton("scale");
    } else if (e.key === "Escape") {
      engine.setTransformMode("select");
      setActiveTransformButton("select");
    }
  });

  // Flush save before tab close or backgrounding
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && currentProject && engine) {
      persistCurrentProject(false, false);
    }
  });
  window.addEventListener("beforeunload", () => {
    if (currentProject && engine) {
      persistCurrentProject(false, false);
    }
  });
}

// App Boot
async function bootstrap() {
  await openDatabase();
  const savedLang = await getSetting("language");
  applyLanguage(savedLang || "fa");

  const mount = $("canvasContainer");
  engine = new StudioSceneEngine(mount, {
    onSelectionChange: () => {
      refreshOutliner();
      syncInspector();
    },
    onTransformChange: () => {
      syncInspector();
    },
    onSceneMutated: () => {
      refreshOutliner();
      syncInspector();
      scheduleAutoSave(true);
    },
    onCameraChange: () => {
      scheduleAutoSave(false);
    },
    onHistoryChange: (canUndo, canRedo) => {
      $("btnUndo").disabled = !canUndo;
      $("btnRedo").disabled = !canRedo;
    },
    onEnvironmentLoaded: () => {
      syncEnvironmentControls();
    },
    onLockedAttempt: () => {
      showToast(t("toastLocked"), "error");
    },
    onContextLost: () => {
      $("webglFallback").classList.remove("hidden");
    },
    onContextRestored: () => {
      $("webglFallback").classList.add("hidden");
    }
  });

  bindUIEvents();

  const activeId = await getSetting("activeProjectId");
  const allProjects = await getAllProjects();
  const target = (activeId && (await getProject(activeId))) || allProjects[0];

  if (target) {
    currentProject = target;
    $("projectNameInput").value = target.name;
    $("mobileProjectName").textContent = target.name;
    engine.loadSceneState(target.sceneState);
    refreshOutliner();
  } else {
    await createAndLoadProject(t("starterProjectName"), false);
  }
}

bootstrap();
