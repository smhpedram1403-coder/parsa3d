import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportAsGLB(rootObject, filenameBase) {
  return new Promise((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      rootObject,
      (result) => {
        if (result instanceof ArrayBuffer) {
          const blob = new Blob([result], { type: "model/gltf-binary" });
          triggerDownload(blob, `${filenameBase}.glb`);
          resolve();
        } else {
          reject(new Error("Unexpected GLTF output"));
        }
      },
      (err) => reject(err),
      { binary: true }
    );
  });
}

export function exportAsGLTF(rootObject, filenameBase) {
  return new Promise((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      rootObject,
      (result) => {
        const json = JSON.stringify(result, null, 2);
        const blob = new Blob([json], { type: "application/json" });
        triggerDownload(blob, `${filenameBase}.gltf`);
        resolve();
      },
      (err) => reject(err),
      { binary: false }
    );
  });
}

export function exportAsOBJ(rootObject, filenameBase) {
  const exporter = new OBJExporter();
  const objText = exporter.parse(rootObject);
  const blob = new Blob([objText], { type: "text/plain;charset=utf-8" });
  triggerDownload(blob, `${filenameBase}.obj`);
}

export function exportAsPNG(renderer, scene, camera, toggleHelpersFn, filenameBase) {
  return new Promise((resolve, reject) => {
    toggleHelpersFn(false);
    renderer.render(scene, camera);
    renderer.domElement.toBlob((blob) => {
      toggleHelpersFn(true);
      renderer.render(scene, camera);
      if (!blob) {
        reject(new Error("PNG capture failed"));
        return;
      }
      triggerDownload(blob, `${filenameBase}.png`);
      resolve();
    }, "image/png");
  });
}

export async function importModelFromFile(file) {
  const name = file.name.toLowerCase();
  const baseTitle = file.name.replace(/\.[^/.]+$/, "");

  if (name.endsWith(".glb") || name.endsWith(".gltf")) {
    const buffer = await file.arrayBuffer();
    const loader = new GLTFLoader();
    return new Promise((resolve, reject) => {
      loader.parse(
        buffer,
        "",
        (gltf) => {
          const model = gltf.scene;
          normalizeImportedObject(model, baseTitle);
          resolve(model);
        },
        (err) => reject(err)
      );
    });
  }

  if (name.endsWith(".obj")) {
    const text = await file.text();
    const loader = new OBJLoader();
    const model = loader.parse(text);
    normalizeImportedObject(model, baseTitle);
    return model;
  }

  throw new Error("Unsupported format");
}

function normalizeImportedObject(root, title) {
  root.name = title || "Imported Model";
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scaleFactor = maxDim > 4 || maxDim < 0.4 ? 2.5 / maxDim : 1;

  root.traverse((child) => {
    if (child.isMesh) {
      if (!child.geometry.attributes.normal) {
        child.geometry.computeVertexNormals();
      }
      let hexColor = "#60a5fa";
      if (child.material && child.material.color) {
        hexColor = "#" + child.material.color.getHexString();
      }
      child.material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(hexColor),
        roughness: 0.45,
        metalness: 0.2
      });
      child.castShadow = true;
      child.receiveShadow = true;
      child.userData = {
        ...child.userData,
        kind: "mesh",
        shapeType: "imported",
        materialType: "standard",
        color: hexColor,
        opacity: 1,
        glossiness: 0.55,
        metalness: 0.2,
        wireframe: false,
        locked: false
      };
    }
  });

  if (scaleFactor !== 1) {
    root.scale.multiplyScalar(scaleFactor);
  }
  root.updateMatrixWorld(true);
  const scaledBox = new THREE.Box3().setFromObject(root);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);
  root.position.x -= scaledCenter.x;
  root.position.z -= scaledCenter.z;
  root.position.y -= scaledBox.min.y;
}
