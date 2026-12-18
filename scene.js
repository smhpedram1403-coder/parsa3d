import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

function generateId(prefix = "obj") {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

function detectSoftwareGl() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export class StudioSceneEngine {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareGl();

    this.scene = new THREE.Scene();
    this.bgColor = "#0f1526";
    this.scene.background = new THREE.Color(this.bgColor);

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 500);
    this.camera.position.set(6, 5, 7);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    container.appendChild(this.renderer.domElement);

    // WebGL context loss handlers
    this.renderer.domElement.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.callbacks.onContextLost?.();
    });
    this.renderer.domElement.addEventListener("webglcontextrestored", () => {
      this.callbacks.onContextRestored?.();
      this.requestRender();
    });

    // Studio PBR reflection environment
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envTexture;
    pmrem.dispose();

    // User root containers
    this.designRoot = new THREE.Group();
    this.designRoot.name = "DesignRoot";
    this.scene.add(this.designRoot);

    this.lightsRoot = new THREE.Group();
    this.lightsRoot.name = "LightsRoot";
    this.scene.add(this.lightsRoot);

    this.helpersRoot = new THREE.Group();
    this.helpersRoot.name = "HelpersRoot";
    this.scene.add(this.helpersRoot);

    // Base studio lighting
    this.hemiLight = new THREE.HemisphereLight(0xcbd5e1, 0x1e293b, 0.7);
    this.scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    this.scene.add(this.ambientLight);

    this.keyLightAngle = 45;
    this.keyLight = new THREE.DirectionalLight(0xfff7ed, 1.8);
    this.updateKeyLightPosition();
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 40;
    const d = 10;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
    this.rimLight.position.set(-7, 6, -7);
    this.scene.add(this.rimLight);

    // Grid & Axes
    this.gridHelper = new THREE.GridHelper(24, 24, 0x3b82f6, 0x1e293b);
    this.gridHelper.material.transparent = true;
    this.gridHelper.material.opacity = 0.65;
    this.helpersRoot.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(6);
    this.helpersRoot.add(this.axesHelper);

    this.showLightHelpers = true;
    this.lightHelpers = new Map();
    this.selectionBoxes = [];

    // OrbitControls
    this.orbitControls = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbitControls.enableDamping = !this.isSoftwareGl;
    this.orbitControls.dampingFactor = 0.06;
    this.orbitControls.minDistance = 1.2;
    this.orbitControls.maxDistance = 120;
    this.orbitControls.target.set(0, 0.6, 0);
    this.orbitControls.update();

    this.cameraGoal = null;
    this.targetGoal = null;

    this.orbitControls.addEventListener("start", () => {
      this.cameraGoal = null;
      this.targetGoal = null;
    });
    this.orbitControls.addEventListener("change", () => {
      this.requestRender();
      this.callbacks.onCameraChange?.();
    });

    // TransformControls (Three r187 uses getHelper())
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformMode = "select";
    this.transformControls.enabled = false;
    this.transformControls.getHelper().visible = false;
    this.scene.add(this.transformControls.getHelper());

    this.transformControls.addEventListener("dragging-changed", (event) => {
      this.orbitControls.enabled = !event.value;
      if (!event.value) {
        this.syncLightHelpers();
        this.updateSelectionBoxes();
        this.pushHistory();
        this.callbacks.onSceneMutated?.();
      }
    });

    this.transformControls.addEventListener("objectChange", () => {
      this.syncLightHelpers();
      this.updateSelectionBoxes();
      this.callbacks.onTransformChange?.();
      this.requestRender();
    });

    // Selection & Multi-Selection
    this.selectedIds = [];
    this.multiSelectMode = false;
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = { x: 0, y: 0 };

    // Undo/Redo stack
    this.history = [];
    this.historyIndex = -1;
    this.isRestoring = false;

    // Render scheduling
    this.renderBusy = false;
    this.renderDirty = false;
    this.frameId = 0;
    this.lastTime = performance.now();

    this.bindViewportEvents();
    this.requestRender();
  }

  bindViewportEvents() {
    const canvas = this.renderer.domElement;

    canvas.addEventListener("pointerdown", (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    });

    canvas.addEventListener("pointerup", (e) => {
      if (this.transformControls.dragging) return;
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist > 5) return;
      if (e.button !== 0) return;

      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);

      // Raycast selectable meshes & light helper proxies
      const candidates = [];
      this.designRoot.children.forEach((obj) => {
        if (obj.visible) candidates.push(obj);
      });
      this.lightHelpers.forEach((helperObj, lightId) => {
        if (helperObj.pickMesh && helperObj.pickMesh.visible) {
          candidates.push(helperObj.pickMesh);
        }
      });

      const hits = this.raycaster.intersectObjects(candidates, true);
      if (hits.length === 0) {
        if (!e.shiftKey && !this.multiSelectMode) {
          this.clearSelection();
        }
        return;
      }

      // Resolve top-level selectable entity under designRoot or light
      let target = hits[0].object;
      if (target.userData.lightId) {
        const lightObj = this.findObjectById(target.userData.lightId);
        if (lightObj) {
          this.selectObject(lightObj.userData.id, e.shiftKey || this.multiSelectMode);
        }
        return;
      }

      while (target.parent && target.parent !== this.designRoot) {
        target = target.parent;
      }

      if (target && target.userData?.id) {
        if (target.userData.locked) {
          this.callbacks.onLockedAttempt?.();
          return;
        }
        this.selectObject(target.userData.id, e.shiftKey || this.multiSelectMode);
      }
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
  }

  resize() {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  afterDraw(cb) {
    const gl = this.renderer.getContext();
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 75);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  requestRender() {
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;
    this.frameId = requestAnimationFrame((now) => {
      this.renderDirty = false;
      const dt = Math.min((now - this.lastTime) / 1000, 0.1);
      this.lastTime = now;

      let keepAnimating = false;
      if (this.cameraGoal && this.targetGoal) {
        const lambda = 10;
        this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, this.cameraGoal.x, lambda, dt);
        this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, this.cameraGoal.y, lambda, dt);
        this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, this.cameraGoal.z, lambda, dt);

        this.orbitControls.target.x = THREE.MathUtils.damp(this.orbitControls.target.x, this.targetGoal.x, lambda, dt);
        this.orbitControls.target.y = THREE.MathUtils.damp(this.orbitControls.target.y, this.targetGoal.y, lambda, dt);
        this.orbitControls.target.z = THREE.MathUtils.damp(this.orbitControls.target.z, this.targetGoal.z, lambda, dt);

        if (
          this.camera.position.distanceTo(this.cameraGoal) < 0.02 &&
          this.orbitControls.target.distanceTo(this.targetGoal) < 0.02
        ) {
          this.camera.position.copy(this.cameraGoal);
          this.orbitControls.target.copy(this.targetGoal);
          this.cameraGoal = null;
          this.targetGoal = null;
        } else {
          keepAnimating = true;
        }
      }

      this.orbitControls.update();
      this.renderer.render(this.scene, this.camera);

      const done = () => {
        this.renderBusy = false;
        if (this.renderDirty || keepAnimating) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }

  // Shape creation
  createGeometryByType(shapeType) {
    switch (shapeType) {
      case "cube":
        return new THREE.BoxGeometry(1.4, 1.4, 1.4);
      case "sphere":
        return new THREE.SphereGeometry(0.85, 32, 24);
      case "cylinder":
        return new THREE.CylinderGeometry(0.7, 0.7, 1.6, 32);
      case "cone":
        return new THREE.ConeGeometry(0.8, 1.6, 32);
      case "plane":
        return new THREE.PlaneGeometry(2.4, 2.4);
      case "torus":
        return new THREE.TorusGeometry(0.8, 0.28, 20, 48);
      case "pyramid":
        return new THREE.ConeGeometry(0.95, 1.5, 4);
      default:
        return new THREE.BoxGeometry(1.2, 1.2, 1.2);
    }
  }

  createMaterial(props) {
    const color = new THREE.Color(props.color || "#3b82f6");
    const opacity = Number(props.opacity ?? 1);
    const transparent = opacity < 0.99 || props.materialType === "glass";
    const glossiness = Number(props.glossiness ?? 0.65);
    const roughness = THREE.MathUtils.clamp(1 - glossiness, 0.02, 1);
    const metalness = Number(props.metalness ?? 0.2);
    const wireframe = Boolean(props.wireframe);

    if (props.materialType === "glass") {
      return new THREE.MeshPhysicalMaterial({
        color,
        roughness: Math.min(roughness, 0.15),
        metalness: 0,
        transmission: this.isSoftwareGl ? 0 : 0.85,
        ior: 1.5,
        thickness: 0.8,
        clearcoat: 1.0,
        transparent: true,
        opacity: this.isSoftwareGl ? Math.min(opacity, 0.45) : opacity,
        wireframe
      });
    }

    if (props.materialType === "metallic") {
      return new THREE.MeshPhysicalMaterial({
        color,
        roughness: Math.min(roughness, 0.35),
        metalness: Math.max(metalness, 0.85),
        anisotropy: 0.6,
        clearcoat: 0.3,
        transparent,
        opacity,
        wireframe
      });
    }

    if (props.materialType === "plastic") {
      return new THREE.MeshPhongMaterial({
        color,
        shininess: Math.round(glossiness * 180) + 10,
        specular: new THREE.Color(0xffffff),
        transparent,
        opacity,
        wireframe
      });
    }

    if (props.materialType === "matte") {
      return new THREE.MeshStandardMaterial({
        color,
        roughness: 0.95,
        metalness: 0.0,
        transparent,
        opacity,
        wireframe
      });
    }

    if (props.materialType === "toon") {
      return new THREE.MeshToonMaterial({
        color,
        transparent,
        opacity,
        wireframe
      });
    }

    return new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      transparent,
      opacity,
      wireframe
    });
  }

  addShape(shapeType, label) {
    const geometry = this.createGeometryByType(shapeType);
    const palette = ["#3b82f6", "#8b5cf6", "#06b6d4", "#ec4899", "#f59e0b", "#10b981"];
    const color = palette[this.designRoot.children.length % palette.length];
    const matProps = {
      materialType: "standard",
      color,
      opacity: 1,
      glossiness: 0.65,
      metalness: 0.2,
      wireframe: false
    };

    const material = this.createMaterial(matProps);
    if (shapeType === "plane") {
      material.side = THREE.DoubleSide;
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const count = this.designRoot.children.length + 1;
    mesh.name = `${label} ${count}`;

    if (shapeType === "plane") {
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(0, 0.02, 0);
    } else if (shapeType === "pyramid") {
      mesh.rotation.y = Math.PI / 4;
      mesh.position.set(0, 0.75, 0);
    } else if (shapeType === "torus") {
      mesh.position.set(0, 1.08, 0);
    } else {
      mesh.position.set(0, 0.8, 0);
    }

    // Offset slightly if multiple objects created at origin
    if (this.designRoot.children.length > 0 && shapeType !== "plane") {
      const offset = ((this.designRoot.children.length % 5) - 2) * 0.45;
      mesh.position.x += offset;
    }

    mesh.userData = {
      id: generateId("mesh"),
      kind: "mesh",
      shapeType,
      locked: false,
      ...matProps
    };

    this.designRoot.add(mesh);
    this.selectObject(mesh.userData.id, false);
    if (this.transformMode === "select") {
      this.setTransformMode("translate");
    }
    this.pushHistory();
    this.callbacks.onSceneMutated?.();
    this.requestRender();
    return mesh;
  }

  addImportedModel(modelGroup) {
    modelGroup.traverse((child) => {
      if (!child.userData.id) {
        child.userData.id = generateId("imp");
      }
    });
    if (!modelGroup.userData.id) {
      modelGroup.userData.id = generateId("grp");
    }
    modelGroup.userData.kind = "group";
    modelGroup.userData.isImported = true;
    modelGroup.userData.locked = false;

    this.designRoot.add(modelGroup);
    this.selectObject(modelGroup.userData.id, false);
    this.pushHistory();
    this.callbacks.onSceneMutated?.();
    this.requestRender();
  }

  addCustomLight(lightType, label) {
    const count = this.lightsRoot.children.length + 1;
    let light;
    if (lightType === "directional") {
      light = new THREE.DirectionalLight(0xfffbeb, 2.2);
      light.position.set(-4, 7, 4);
    } else {
      light = new THREE.PointLight(0x93c5fd, 3.0, 30, 1.5);
      light.position.set(2.5, 3.5, 2.5);
    }
    light.name = `${label} ${count}`;
    light.userData = {
      id: generateId("light"),
      kind: "light",
      lightType,
      locked: false,
      color: "#" + light.color.getHexString(),
      intensity: light.intensity
    };

    this.lightsRoot.add(light);
    this.attachLightHelper(light);
    this.selectObject(light.userData.id, false);
    if (this.transformMode === "select") {
      this.setTransformMode("translate");
    }
    this.pushHistory();
    this.callbacks.onSceneMutated?.();
    this.requestRender();
    return light;
  }

  attachLightHelper(light) {
    const id = light.userData.id;
    this.removeLightHelper(id);

    const pickGeo = new THREE.SphereGeometry(0.32, 14, 12);
    const pickMat = new THREE.MeshBasicMaterial({
      color: light.color,
      wireframe: true
    });
    const pickMesh = new THREE.Mesh(pickGeo, pickMat);
    pickMesh.position.copy(light.position);
    pickMesh.userData.lightId = id;
    pickMesh.visible = this.showLightHelpers && light.visible;
    this.helpersRoot.add(pickMesh);

    let threeHelper = null;
    if (light.isPointLight) {
      threeHelper = new THREE.PointLightHelper(light, 0.45);
    } else if (light.isDirectionalLight) {
      threeHelper = new THREE.DirectionalLightHelper(light, 0.8);
    }
    if (threeHelper) {
      threeHelper.visible = this.showLightHelpers && light.visible;
      this.helpersRoot.add(threeHelper);
    }

    this.lightHelpers.set(id, { light, pickMesh, threeHelper });
  }

  removeLightHelper(id) {
    const entry = this.lightHelpers.get(id);
    if (!entry) return;
    if (entry.pickMesh) {
      entry.pickMesh.geometry.dispose();
      entry.pickMesh.material.dispose();
      this.helpersRoot.remove(entry.pickMesh);
    }
    if (entry.threeHelper) {
      entry.threeHelper.dispose?.();
      this.helpersRoot.remove(entry.threeHelper);
    }
    this.lightHelpers.delete(id);
  }

  syncLightHelpers() {
    this.lightHelpers.forEach((entry) => {
      const { light, pickMesh, threeHelper } = entry;
      if (pickMesh) {
        pickMesh.position.copy(light.position);
        pickMesh.material.color.copy(light.color);
        pickMesh.visible = this.showLightHelpers && light.visible;
      }
      if (threeHelper) {
        threeHelper.visible = this.showLightHelpers && light.visible;
        threeHelper.update?.();
      }
    });
  }

  // Selection Management
  findObjectById(id) {
    let found = this.designRoot.children.find((o) => o.userData?.id === id);
    if (found) return found;
    found = this.lightsRoot.children.find((l) => l.userData?.id === id);
    return found || null;
  }

  getSelectedObjects() {
    return this.selectedIds.map((id) => this.findObjectById(id)).filter(Boolean);
  }

  selectObject(id, additive = false) {
    const obj = this.findObjectById(id);
    if (!obj) return;

    if (additive) {
      if (this.selectedIds.includes(id)) {
        this.selectedIds = this.selectedIds.filter((item) => item !== id);
      } else {
        this.selectedIds.push(id);
      }
    } else {
      this.selectedIds = [id];
    }

    this.refreshSelectionGizmo();
    this.callbacks.onSelectionChange?.(this.getSelectedObjects());
    this.requestRender();
  }

  clearSelection() {
    if (this.selectedIds.length === 0) return;
    this.selectedIds = [];
    this.refreshSelectionGizmo();
    this.callbacks.onSelectionChange?.([]);
    this.requestRender();
  }

  refreshSelectionGizmo() {
    // Clear old selection box helpers
    this.selectionBoxes.forEach((box) => {
      this.helpersRoot.remove(box);
      box.dispose?.();
    });
    this.selectionBoxes = [];

    const selected = this.getSelectedObjects();
    selected.forEach((obj) => {
      if (obj.userData.kind !== "light") {
        const box = new THREE.BoxHelper(obj, 0x60a5fa);
        this.helpersRoot.add(box);
        this.selectionBoxes.push(box);
      }
    });

    if (selected.length === 1 && !selected[0].userData.locked && this.transformMode !== "select") {
      this.transformControls.attach(selected[0]);
      this.transformControls.enabled = true;
      this.transformControls.getHelper().visible = true;
      this.transformControls.setMode(this.transformMode);
    } else {
      this.transformControls.detach();
      this.transformControls.enabled = false;
      this.transformControls.getHelper().visible = false;
    }
  }

  updateSelectionBoxes() {
    this.selectionBoxes.forEach((box) => box.update());
  }

  setTransformMode(mode) {
    this.transformMode = mode;
    this.refreshSelectionGizmo();
    this.requestRender();
  }

  setMultiSelectMode(enabled) {
    this.multiSelectMode = Boolean(enabled);
  }

  // Duplicate / Delete / Group / Ungroup
  duplicateSelected() {
    const selected = this.getSelectedObjects();
    if (selected.length === 0) return;

    const newIds = [];
    selected.forEach((obj) => {
      if (obj.userData.kind === "light") {
        const clone = obj.clone();
        clone.position.x += 1;
        clone.name = `${obj.name} Copy`;
        clone.userData = { ...obj.userData, id: generateId("light"), locked: false };
        this.lightsRoot.add(clone);
        this.attachLightHelper(clone);
        newIds.push(clone.userData.id);
      } else {
        const clone = this.deepCloneEntity(obj);
        clone.position.x += 1.2;
        clone.name = `${obj.name} Copy`;
        this.designRoot.add(clone);
        newIds.push(clone.userData.id);
      }
    });

    this.selectedIds = newIds;
    this.refreshSelectionGizmo();
    this.pushHistory();
    this.callbacks.onSelectionChange?.(this.getSelectedObjects());
    this.callbacks.onSceneMutated?.();
    this.requestRender();
  }

  deepCloneEntity(obj) {
    const clone = obj.clone(false);
    clone.userData = { ...obj.userData, id: generateId(obj.isGroup ? "grp" : "mesh"), locked: false };
    if (obj.isMesh) {
      clone.geometry = obj.geometry.clone();
      clone.material = obj.material.clone();
      clone.castShadow = true;
      clone.receiveShadow = true;
    }
    obj.children.forEach((child) => {
      clone.add(this.deepCloneEntity(child));
    });
    return clone;
  }

  deleteSelected() {
    const selected = this.getSelectedObjects();
    if (selected.length === 0) return;

    this.transformControls.detach();
    selected.forEach((obj) => {
      if (obj.userData.locked) return;
      if (obj.userData.kind === "light") {
        this.removeLightHelper(obj.userData.id);
        this.lightsRoot.remove(obj);
      } else {
        this.disposeObject3D(obj);
        this.designRoot.remove(obj);
      }
    });

    this.selectedIds = [];
    this.refreshSelectionGizmo();
    this.pushHistory();
    this.callbacks.onSelectionChange?.([]);
    this.callbacks.onSceneMutated?.();
    this.requestRender();
  }

  disposeObject3D(obj) {
    obj.traverse((child) => {
      if (child.isMesh) {
        child.geometry?.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material?.dispose();
        }
      }
    });
  }

  groupSelected(defaultGroupName = "Group") {
    const meshObjects = this.getSelectedObjects().filter((o) => o.userData.kind !== "light" && !o.userData.locked);
    if (meshObjects.length < 2) return false;

    const center = new THREE.Vector3();
    meshObjects.forEach((o) => center.add(o.position));
    center.divideScalar(meshObjects.length);

    const group = new THREE.Group();
    group.name = `${defaultGroupName} ${this.designRoot.children.length + 1}`;
    group.position.copy(center);
    group.userData = {
      id: generateId("grp"),
      kind: "group",
      locked: false
    };

    this.designRoot.add(group);
    meshObjects.forEach((obj) => {
      group.attach(obj);
    });

    this.selectedIds = [group.userData.id];
    this.refreshSelectionGizmo();
    this.pushHistory();
    this.callbacks.onSelectionChange?.([group]);
    this.callbacks.onSceneMutated?.();
    this.requestRender();
    return true;
  }

  ungroupSelected() {
    const selected = this.getSelectedObjects();
    const groups = selected.filter((o) => o.isGroup && o.userData.kind === "group" && !o.userData.locked);
    if (groups.length === 0) return false;

    const newSelection = [];
    groups.forEach((group) => {
      const children = [...group.children];
      children.forEach((child) => {
        this.designRoot.attach(child);
        if (!child.userData.id) child.userData.id = generateId("mesh");
        newSelection.push(child.userData.id);
      });
      this.designRoot.remove(group);
    });

    this.selectedIds = newSelection;
    this.refreshSelectionGizmo();
    this.pushHistory();
    this.callbacks.onSelectionChange?.(this.getSelectedObjects());
    this.callbacks.onSceneMutated?.();
    this.requestRender();
    return true;
  }

  // Update object properties from Inspector
  applyMaterialToEntity(entity, updates) {
    entity.traverse((child) => {
      if (child.isMesh) {
        const merged = {
          materialType: updates.materialType ?? child.userData.materialType ?? "standard",
          color: updates.color ?? child.userData.color ?? "#3b82f6",
          opacity: updates.opacity ?? child.userData.opacity ?? 1,
          glossiness: updates.glossiness ?? child.userData.glossiness ?? 0.65,
          metalness: updates.metalness ?? child.userData.metalness ?? 0.2,
          wireframe: updates.wireframe ?? child.userData.wireframe ?? false
        };
        const oldMat = child.material;
        const newMat = this.createMaterial(merged);
        if (child.userData.shapeType === "plane") {
          newMat.side = THREE.DoubleSide;
        }
        child.material = newMat;
        oldMat?.dispose();
        Object.assign(child.userData, merged);
      }
    });
    if (entity.isGroup) {
      Object.assign(entity.userData, updates);
    }
    this.requestRender();
  }

  updateKeyLightPosition() {
    const rad = THREE.MathUtils.degToRad(this.keyLightAngle);
    const radius = 10;
    this.keyLight.position.set(Math.cos(rad) * radius, 11, Math.sin(rad) * radius);
  }

  setEnvironmentSettings({ bgColor, ambientIntensity, keyIntensity, keyAngle }) {
    if (bgColor !== undefined) {
      this.bgColor = bgColor;
      this.scene.background = new THREE.Color(bgColor);
    }
    if (ambientIntensity !== undefined) {
      this.ambientLight.intensity = Number(ambientIntensity);
    }
    if (keyIntensity !== undefined) {
      this.keyLight.intensity = Number(keyIntensity);
    }
    if (keyAngle !== undefined) {
      this.keyLightAngle = Number(keyAngle);
      this.updateKeyLightPosition();
    }
    this.requestRender();
  }

  setHelpersVisibility({ grid, axes, lights }) {
    if (grid !== undefined) this.gridHelper.visible = grid;
    if (axes !== undefined) this.axesHelper.visible = axes;
    if (lights !== undefined) {
      this.showLightHelpers = lights;
      this.syncLightHelpers();
    }
    this.requestRender();
  }

  setCameraPreset(preset) {
    const dist = 10;
    const target = new THREE.Vector3(0, 0.6, 0);
    const pos = new THREE.Vector3(6, 5, 7);

    switch (preset) {
      case "front":
        pos.set(0, 1.5, dist);
        break;
      case "top":
        pos.set(0, dist + 2, 0.01);
        break;
      case "right":
        pos.set(dist, 1.5, 0);
        break;
      case "left":
        pos.set(-dist, 1.5, 0);
        break;
      case "perspective":
      default:
        pos.set(6, 5, 7);
        break;
    }

    this.cameraGoal = pos;
    this.targetGoal = target;
    this.requestRender();
  }

  zoomStep(factor) {
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.orbitControls.target);
    dir.multiplyScalar(factor);
    if (dir.length() < this.orbitControls.minDistance || dir.length() > this.orbitControls.maxDistance) {
      return;
    }
    this.cameraGoal = this.orbitControls.target.clone().add(dir);
    this.targetGoal = this.orbitControls.target.clone();
    this.requestRender();
  }

  focusSelected() {
    const selected = this.getSelectedObjects();
    if (selected.length === 0) {
      this.setCameraPreset("perspective");
      return;
    }
    const box = new THREE.Box3();
    selected.forEach((obj) => box.expandByObject(obj));
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length(), 1.5);
    const offset = new THREE.Vector3(radius * 1.3, radius * 0.9, radius * 1.3);
    this.targetGoal = center;
    this.cameraGoal = center.clone().add(offset);
    this.requestRender();
  }

  // Capture clean canvas thumbnail for IndexedDB "My Projects" page
  captureThumbnail() {
    const prevGrid = this.gridHelper.visible;
    const prevAxes = this.axesHelper.visible;
    const prevTransformVis = this.transformControls.getHelper().visible;
    const prevBoxes = this.selectionBoxes.map((b) => b.visible);

    this.gridHelper.visible = true;
    this.axesHelper.visible = false;
    this.transformControls.getHelper().visible = false;
    this.selectionBoxes.forEach((b) => (b.visible = false));

    this.renderer.render(this.scene, this.camera);
    const dataUrl = this.renderer.domElement.toDataURL("image/jpeg", 0.72);

    this.gridHelper.visible = prevGrid;
    this.axesHelper.visible = prevAxes;
    this.transformControls.getHelper().visible = prevTransformVis;
    this.selectionBoxes.forEach((b, idx) => (b.visible = prevBoxes[idx]));
    this.renderer.render(this.scene, this.camera);

    return dataUrl;
  }

  toggleAllHelpersForExport(visible) {
    this.helpersRoot.visible = visible;
    if (this.transformControls.object && this.transformMode !== "select") {
      this.transformControls.getHelper().visible = visible;
    }
  }

  // Serialization & Deserialization for Undo/Redo and IndexedDB
  serializeEntity(obj) {
    const base = {
      id: obj.userData.id,
      name: obj.name,
      kind: obj.userData.kind || (obj.isGroup ? "group" : "mesh"),
      visible: obj.visible,
      locked: Boolean(obj.userData.locked),
      position: obj.position.toArray(),
      rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
      scale: obj.scale.toArray()
    };

    if (obj.isMesh) {
      base.shapeType = obj.userData.shapeType || "cube";
      base.materialType = obj.userData.materialType || "standard";
      base.color = obj.userData.color || "#3b82f6";
      base.opacity = obj.userData.opacity ?? 1;
      base.glossiness = obj.userData.glossiness ?? 0.65;
      base.metalness = obj.userData.metalness ?? 0.2;
      base.wireframe = Boolean(obj.userData.wireframe);
      if (base.shapeType === "imported") {
        base.geometryJSON = obj.geometry.toJSON();
      }
    } else if (obj.isGroup) {
      base.isImported = Boolean(obj.userData.isImported);
      base.children = obj.children.map((c) => this.serializeEntity(c));
    }

    return base;
  }

  deserializeEntity(data) {
    if (data.kind === "group" || Array.isArray(data.children)) {
      const group = new THREE.Group();
      group.name = data.name || "Group";
      group.visible = data.visible !== false;
      group.position.fromArray(data.position || [0, 0, 0]);
      group.rotation.set(...(data.rotation || [0, 0, 0]));
      group.scale.fromArray(data.scale || [1, 1, 1]);
      group.userData = {
        id: data.id || generateId("grp"),
        kind: "group",
        isImported: Boolean(data.isImported),
        locked: Boolean(data.locked)
      };
      (data.children || []).forEach((childData) => {
        group.add(this.deserializeEntity(childData));
      });
      return group;
    }

    let geometry;
    if (data.shapeType === "imported" && data.geometryJSON) {
      const loader = new THREE.BufferGeometryLoader();
      geometry = loader.parse(data.geometryJSON);
    } else {
      geometry = this.createGeometryByType(data.shapeType || "cube");
    }

    const matProps = {
      materialType: data.materialType || "standard",
      color: data.color || "#3b82f6",
      opacity: data.opacity ?? 1,
      glossiness: data.glossiness ?? 0.65,
      metalness: data.metalness ?? 0.2,
      wireframe: Boolean(data.wireframe)
    };
    const material = this.createMaterial(matProps);
    if (data.shapeType === "plane") {
      material.side = THREE.DoubleSide;
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = data.name || "Object";
    mesh.visible = data.visible !== false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.fromArray(data.position || [0, 0, 0]);
    mesh.rotation.set(...(data.rotation || [0, 0, 0]));
    mesh.scale.fromArray(data.scale || [1, 1, 1]);
    mesh.userData = {
      id: data.id || generateId("mesh"),
      kind: "mesh",
      shapeType: data.shapeType || "cube",
      locked: Boolean(data.locked),
      ...matProps
    };
    return mesh;
  }

  serializeSceneState() {
    return {
      objects: this.designRoot.children.map((obj) => this.serializeEntity(obj)),
      lights: this.lightsRoot.children.map((l) => ({
        id: l.userData.id,
        name: l.name,
        lightType: l.userData.lightType || (l.isDirectionalLight ? "directional" : "point"),
        visible: l.visible,
        locked: Boolean(l.userData.locked),
        position: l.position.toArray(),
        color: l.userData.color || "#" + l.color.getHexString(),
        intensity: l.intensity
      })),
      environment: {
        bgColor: this.bgColor,
        ambientIntensity: this.ambientLight.intensity,
        keyIntensity: this.keyLight.intensity,
        keyAngle: this.keyLightAngle
      },
      helpers: {
        grid: this.gridHelper.visible,
        axes: this.axesHelper.visible,
        lights: this.showLightHelpers
      },
      camera: {
        position: this.camera.position.toArray(),
        target: this.orbitControls.target.toArray()
      }
    };
  }

  loadSceneState(state, preserveHistory = false) {
    this.isRestoring = true;
    this.transformControls.detach();
    this.selectedIds = [];

    // Clear existing objects
    [...this.designRoot.children].forEach((obj) => {
      this.disposeObject3D(obj);
      this.designRoot.remove(obj);
    });

    // Clear existing custom lights
    [...this.lightsRoot.children].forEach((l) => {
      this.removeLightHelper(l.userData.id);
      this.lightsRoot.remove(l);
    });

    if (state?.environment) {
      this.setEnvironmentSettings(state.environment);
    }

    if (state?.helpers) {
      this.setHelpersVisibility(state.helpers);
    }

    if (state?.camera) {
      this.cameraGoal = null;
      this.targetGoal = null;
      if (state.camera.position) {
        this.camera.position.fromArray(state.camera.position);
      }
      if (state.camera.target) {
        this.orbitControls.target.fromArray(state.camera.target);
      }
      this.orbitControls.update();
    }

    (state?.objects || []).forEach((objData) => {
      this.designRoot.add(this.deserializeEntity(objData));
    });

    (state?.lights || []).forEach((lData) => {
      let light;
      if (lData.lightType === "directional") {
        light = new THREE.DirectionalLight(new THREE.Color(lData.color || "#fffbeb"), lData.intensity ?? 2);
      } else {
        light = new THREE.PointLight(new THREE.Color(lData.color || "#93c5fd"), lData.intensity ?? 3, 30, 1.5);
      }
      light.name = lData.name || "Light";
      light.visible = lData.visible !== false;
      light.position.fromArray(lData.position || [2, 4, 2]);
      light.userData = {
        id: lData.id || generateId("light"),
        kind: "light",
        lightType: lData.lightType || "point",
        locked: Boolean(lData.locked),
        color: lData.color || "#93c5fd",
        intensity: lData.intensity ?? 2
      };
      this.lightsRoot.add(light);
      this.attachLightHelper(light);
    });

    this.refreshSelectionGizmo();
    this.isRestoring = false;

    if (!preserveHistory) {
      this.history = [JSON.stringify(this.serializeSceneState())];
      this.historyIndex = 0;
    }

    this.callbacks.onSelectionChange?.([]);
    this.callbacks.onHistoryChange?.(this.canUndo(), this.canRedo());
    this.callbacks.onEnvironmentLoaded?.();
    this.requestRender();
  }

  // Undo / Redo
  pushHistory() {
    if (this.isRestoring) return;
    const snapshot = JSON.stringify(this.serializeSceneState());
    if (this.history[this.historyIndex] === snapshot) return;

    this.history = this.history.slice(0, this.historyIndex + 1);
    this.history.push(snapshot);
    if (this.history.length > 40) {
      this.history.shift();
    } else {
      this.historyIndex++;
    }
    this.historyIndex = this.history.length - 1;
    this.callbacks.onHistoryChange?.(this.canUndo(), this.canRedo());
  }

  canUndo() {
    return this.historyIndex > 0;
  }

  canRedo() {
    return this.historyIndex < this.history.length - 1;
  }

  undo() {
    if (!this.canUndo()) return false;
    this.historyIndex--;
    const state = JSON.parse(this.history[this.historyIndex]);
    this.loadSceneState(state, true);
    this.callbacks.onHistoryChange?.(this.canUndo(), this.canRedo());
    this.callbacks.onSceneMutated?.();
    return true;
  }

  redo() {
    if (!this.canRedo()) return false;
    this.historyIndex++;
    const state = JSON.parse(this.history[this.historyIndex]);
    this.loadSceneState(state, true);
    this.callbacks.onHistoryChange?.(this.canUndo(), this.canRedo());
    this.callbacks.onSceneMutated?.();
    return true;
  }

  getOutlinerEntities() {
    return [...this.designRoot.children, ...this.lightsRoot.children];
  }
}
