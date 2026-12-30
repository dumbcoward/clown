import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
    SparkRenderer,
    SplatEdit,
    SplatEditRgbaBlendMode,
    SplatEditSdf,
    SplatEditSdfType,
    SplatMesh,
} from '@sparkjsdev/spark';

const app = document.querySelector('#app');
const status = document.querySelector('#status');
const welcomeMessage = document.querySelector('#welcome-message');
const kissCounter = document.querySelector('#kiss-counter');
const meowAudioUrls = Object.values(
    import.meta.glob('./assets/meow*.m4a', {
        eager: true,
        import: 'default',
        query: '?url',
    }),
);

// Coordinates are in the SPZ file's local space, before the viewer recenters it.
const SPLAT_CULL_ORIGIN = new THREE.Vector3(0, 0, 0);
const SPLAT_CULL_RADIUS = 1.5;

// Direction from the camera target; change x, y, z to adjust the starting angle.
const CAMERA_START_DIRECTION = new THREE.Vector3(-1.5, 1.5, 3);
// Distance from the camera target, in scene units.
const CAMERA_START_DISTANCE = 6.176;

async function loadMeowAudioPlayers() {
    if (meowAudioUrls.length === 0) {
        throw new Error('No meow audio files were found in src/assets.');
    }

    // Fetch every clip before interaction so playback does not depend on a network request.
    return Promise.all(meowAudioUrls.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Failed to load meow audio (${response.status}): ${url}`);
        }

        const audioUrl = URL.createObjectURL(await response.blob());
        const player = new Audio(audioUrl);
        player.preload = 'auto';
        player.load();
        return player;
    }));
}

function playRandomMeow(meowAudioPlayers) {
    const player = meowAudioPlayers[
        Math.floor(Math.random() * meowAudioPlayers.length)
    ];
    if (!player.paused || player.currentTime > 0) {
        player.pause();
        player.currentTime = 0;
    }
    player.play().catch((error) => {
        console.error('Failed to play a meow:', error);
    });
}

function getFocusedBounds(splat) {
    const count = splat.splats.getNumSplats();
    if (count === 0) {
        throw new Error('The splat file contains no renderable splats.');
    }

    const coordinates = [
        new Float32Array(count),
        new Float32Array(count),
        new Float32Array(count),
    ];
    splat.splats.forEachSplat((index, center) => {
        coordinates[0][index] = center.x;
        coordinates[1][index] = center.y;
        coordinates[2][index] = center.z;
    });

    // Ignore distant background outliers when framing the main subject.
    const trim = Math.floor(count * 0.025);
    const min = new THREE.Vector3();
    const max = new THREE.Vector3();
    for (let axis = 0; axis < coordinates.length; axis++) {
        const values = coordinates[axis];
        values.sort();
        min.setComponent(axis, values[trim]);
        max.setComponent(axis, values[count - trim - 1]);
    }
    return new THREE.Box3(min, max);
}

function centerSplatAtOrigin(splat) {
    const bounds = getFocusedBounds(splat);
    if (bounds.isEmpty()) {
        throw new Error('The splat file contains no renderable splats.');
    }

    const center = bounds.getCenter(new THREE.Vector3());
    splat.position.sub(center);
    return { center, bounds };
}

function addMomoHitbox(scene, bounds, center) {
    const hitboxBounds = bounds.clone().translate(center.clone().negate());

    // Scale the centered model bounds to fit the clickable region.
    const hitboxScale = new THREE.Vector3(0.1, 0.07, 0.12);

    // Offset uses scene units; Euler rotation uses radians.
    const hitboxOffset = new THREE.Vector3(0.115, -0.15, 0.35);
    const hitboxRotation = new THREE.Euler(0, 0, 0);
    hitboxBounds.min.multiply(hitboxScale).add(hitboxOffset);
    hitboxBounds.max.multiply(hitboxScale).add(hitboxOffset);

    const hitboxSize = hitboxBounds.getSize(new THREE.Vector3());
    const hitboxCenter = hitboxBounds.getCenter(new THREE.Vector3());
    const hitbox = new THREE.Mesh(
        new THREE.BoxGeometry(hitboxSize.x, hitboxSize.y, hitboxSize.z),
        new THREE.MeshBasicMaterial({
            colorWrite: false,
            depthWrite: false,
            side: THREE.DoubleSide,
        }),
    );
    hitbox.position.copy(hitboxCenter);
    hitbox.rotation.copy(hitboxRotation);
    scene.add(hitbox);

    // optional debug outline for the hitbox
    const outline = new THREE.Box3Helper(hitboxBounds, 0x00aaff);
    outline.rotation.copy(hitboxRotation);
    //scene.add(outline);

    return hitbox;
}

function fadeWelcomeMessage() {
    if (welcomeMessage.hidden || welcomeMessage.classList.contains('is-fading')) {
        return;
    }

    welcomeMessage.classList.add('is-fading');
    welcomeMessage.addEventListener('transitionend', () => {
        welcomeMessage.hidden = true;
    }, { once: true });
}

function addMomoHitboxInteraction(hitbox, camera, canvas, meowAudioPlayers) {
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const maxClickDurationMs = 200;
    const maxPointerMovement = 8;
    const minKissRotationDegrees = 0;
    const maxKissRotationDegrees = 90;
    let pointerDown = null;
    let activeKissAnimations = 0;
    let kissCount = 0;

    function isPointerOverHitbox(event) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            return false;
        }

        pointer.set(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        camera.updateMatrixWorld(true);
        hitbox.updateWorldMatrix(true, false);
        raycaster.setFromCamera(pointer, camera);
        return raycaster.intersectObject(hitbox).length > 0;
    }

    function playKissAnimation(event) {
        fadeWelcomeMessage();

        const lips = document.createElement('span');
        lips.className = 'kiss-animation';
        lips.textContent = '💋';
        lips.setAttribute('aria-hidden', 'true');
        lips.style.left = `${event.clientX}px`;
        lips.style.top = `${event.clientY}px`;
        const rotation = minKissRotationDegrees
            + Math.random() * (maxKissRotationDegrees - minKissRotationDegrees);
        lips.style.setProperty('--kiss-rotation', `${rotation}deg`);
        canvas.classList.add('is-kissing');
        activeKissAnimations++;
        document.body.append(lips);

        lips.addEventListener('animationend', () => {
            lips.remove();
            activeKissAnimations--;
            if (activeKissAnimations === 0) {
                canvas.classList.remove('is-kissing');
            }
        }, { once: true });
    }

    // A kiss must be a quick press and release on the hitbox without dragging.
    canvas.addEventListener('pointerdown', (event) => {
        pointerDown = null;
        if (event.button !== 0 || !event.isPrimary || !isPointerOverHitbox(event)) {
            return;
        }

        pointerDown = {
            pointerId: event.pointerId,
            startedAt: event.timeStamp,
            x: event.clientX,
            y: event.clientY,
            moved: false,
        };
    });

    canvas.addEventListener('pointermove', (event) => {
        if (!pointerDown || event.pointerId !== pointerDown.pointerId) {
            return;
        }

        const movement = Math.hypot(
            event.clientX - pointerDown.x,
            event.clientY - pointerDown.y,
        );
        if (movement > maxPointerMovement) {
            pointerDown.moved = true;
        }
    });

    canvas.addEventListener('pointerup', (event) => {
        const press = pointerDown;
        pointerDown = null;
        if (
            !press
            || event.pointerId !== press.pointerId
            || event.button !== 0
            || press.moved
            || Math.hypot(event.clientX - press.x, event.clientY - press.y) > maxPointerMovement
            || event.timeStamp - press.startedAt > maxClickDurationMs
            || !isPointerOverHitbox(event)
        ) {
            return;
        }

        playKissAnimation(event);
        playRandomMeow(meowAudioPlayers);
        kissCount++;
        kissCounter.textContent = `${kissCount}`;
        kissCounter.hidden = false;
    });

    canvas.addEventListener('pointercancel', () => {
        pointerDown = null;
    });
}

function addSplatCulling(splat) {
    if (!Number.isFinite(SPLAT_CULL_RADIUS) || SPLAT_CULL_RADIUS <= 0) {
        throw new Error('The splat cull radius must be a positive number.');
    }
    if (!SPLAT_CULL_ORIGIN.toArray().every(Number.isFinite)) {
        throw new Error('The splat cull origin must contain finite coordinates.');
    }

    const cullEdit = new SplatEdit({
        rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY,
    });
    const cullSphere = new SplatEditSdf({
        type: SplatEditSdfType.SPHERE,
        invert: true,
        opacity: 0,
        radius: SPLAT_CULL_RADIUS,
    });
    cullSphere.position.copy(SPLAT_CULL_ORIGIN);
    cullEdit.add(cullSphere);
    splat.add(cullEdit);
}

async function startViewer() {
    const meowAudioPlayersPromise = loadMeowAudioPlayers();
    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(
        40,
        window.innerWidth / window.innerHeight,
        0.01,
        1000,
    );
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    app.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.enablePan = true;

    scene.add(new SparkRenderer({ renderer, maxStdDev: 2, focalAdjustment: 2 }));

    const splat = new SplatMesh({
        url: new URL('./assets/momo_sleeping_angel.spz', import.meta.url).href,
    });
    scene.add(splat);
    const [meowAudioPlayers] = await Promise.all([
        meowAudioPlayersPromise,
        splat.initialized,
    ]);

    const { center, bounds } = centerSplatAtOrigin(splat);
    const hitbox = addMomoHitbox(scene, bounds, center);
    addMomoHitboxInteraction(hitbox, camera, renderer.domElement, meowAudioPlayers);

    addSplatCulling(splat);

    const focusPoint = SPLAT_CULL_ORIGIN.clone().sub(center);
    controls.target.copy(focusPoint);
    camera.near = Math.max(SPLAT_CULL_RADIUS / 1000, 0.001);
    camera.far = CAMERA_START_DISTANCE + SPLAT_CULL_RADIUS * 8;
    const cameraStartOffset = CAMERA_START_DIRECTION.clone()
        .normalize()
        .multiplyScalar(CAMERA_START_DISTANCE);
    camera.position.copy(focusPoint).add(cameraStartOffset);
    camera.updateProjectionMatrix();
    controls.minDistance = SPLAT_CULL_RADIUS * 0.1;
    controls.maxDistance = Math.max(SPLAT_CULL_RADIUS * 4, CAMERA_START_DISTANCE);
    controls.update();

    function resize() {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    }
    window.addEventListener('resize', resize);

    welcomeMessage.classList.add('is-visible');
    status.classList.add('is-fading');
    status.addEventListener('transitionend', () => {
        status.hidden = true;
    }, { once: true });

    renderer.setAnimationLoop(() => {
        controls.update();
        renderer.render(scene, camera);
    });
}

startViewer().catch((error) => {
    console.error('Failed to load the Gaussian splat viewer:', error);
    status.dataset.error = 'true';
    status.textContent = `Could not load the viewer: ${error.message}`;
});
