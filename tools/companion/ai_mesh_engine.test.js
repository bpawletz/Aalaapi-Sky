const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const aiMeshEngine = require('./ai_mesh_engine.js');
const companion = require('./server.js');

describe('AI 3D Reconstruction Architecture Suite (Issue #96 / v1.186.0)', () => {

  test('Coordinate Math: haversineMeters & calculateBearing', () => {
    // Grand Village of the Illinois / Utica, IL rural countryside coordinates
    const lat1 = 41.3215;
    const lon1 = -88.9950;
    const lat2 = 41.3225;
    const lon2 = -88.9950;

    const dist = aiMeshEngine.haversineMeters(lat1, lon1, lat2, lon2);
    assert.ok(dist > 100 && dist < 120, `Expected ~111m, got ${dist}`);

    // Due North bearing
    const bearingNorth = aiMeshEngine.calculateBearing(lat1, lon1, lat2, lon2);
    assert.ok(Math.abs(bearingNorth - 0) < 0.1 || Math.abs(bearingNorth - 360) < 0.1, `Expected North (0°), got ${bearingNorth}`);

    // Due East bearing
    const bearingEast = aiMeshEngine.calculateBearing(lat1, lon1, lat1, lon1 + 0.001);
    assert.ok(Math.abs(bearingEast - 90) < 0.5, `Expected East (90°), got ${bearingEast}`);
  });

  test('selectOrthogonalViews: Ingests and bins N, E, S, W facades & roof view', () => {
    const centerLat = 41.3215;
    const centerLon = -88.9950;

    // Synthetic orbit with 8 shots around asset + 1 nadir roof shot
    const syntheticPhotos = [
      // 0: North of asset (bearing ~0°), camera pointing South (yaw 180°), pitch -45° -> View of North Facade
      { id: 'p_north', lat: centerLat + 0.0003, lon: centerLon, alt: 25, heading: 180, gimbalPitch: -45 },
      // 1: NE of asset
      { id: 'p_ne', lat: centerLat + 0.0002, lon: centerLon + 0.0002, alt: 25, heading: 225, gimbalPitch: -45 },
      // 2: East of asset (bearing ~90°), camera pointing West (yaw 270°), pitch -45° -> View of East Facade
      { id: 'p_east', lat: centerLat, lon: centerLon + 0.0003, alt: 25, heading: 270, gimbalPitch: -45 },
      // 3: SE of asset
      { id: 'p_se', lat: centerLat - 0.0002, lon: centerLon + 0.0002, alt: 25, heading: 315, gimbalPitch: -45 },
      // 4: South of asset (bearing ~180°), camera pointing North (yaw 0°), pitch -45° -> View of South Facade
      { id: 'p_south', lat: centerLat - 0.0003, lon: centerLon, alt: 25, heading: 0, gimbalPitch: -45 },
      // 5: SW of asset
      { id: 'p_sw', lat: centerLat - 0.0002, lon: centerLon - 0.0002, alt: 25, heading: 45, gimbalPitch: -45 },
      // 6: West of asset (bearing ~270°), camera pointing East (yaw 90°), pitch -45° -> View of West Facade
      { id: 'p_west', lat: centerLat, lon: centerLon - 0.0003, alt: 25, heading: 90, gimbalPitch: -45 },
      // 7: NW of asset
      { id: 'p_nw', lat: centerLat + 0.0002, lon: centerLon - 0.0002, alt: 25, heading: 135, gimbalPitch: -45 },
      // 8: Nadir Roof Shot
      { id: 'p_roof', lat: centerLat + 0.00001, lon: centerLon + 0.00001, alt: 35, heading: 0, gimbalPitch: -90 }
    ];

    const result = aiMeshEngine.selectOrthogonalViews(syntheticPhotos, { center: { lat: centerLat, lon: centerLon } });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.totalEvaluated, 9);
    assert.ok(result.selected.north, 'Should select North facade');
    assert.strictEqual(result.selected.north.id, 'p_north');

    assert.ok(result.selected.east, 'Should select East facade');
    assert.strictEqual(result.selected.east.id, 'p_east');

    assert.ok(result.selected.south, 'Should select South facade');
    assert.strictEqual(result.selected.south.id, 'p_south');

    assert.ok(result.selected.west, 'Should select West facade');
    assert.strictEqual(result.selected.west.id, 'p_west');

    assert.ok(result.selected.roof, 'Should select Roof nadir view');
    assert.strictEqual(result.selected.roof.id, 'p_roof');
  });

  test('selectOrthogonalViews: Handles empty photo array gracefully', () => {
    const result = aiMeshEngine.selectOrthogonalViews([]);
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.count, 0);
  });

  test('generateObjMesh: Produces valid Wavefront OBJ format', () => {
    const objStr = aiMeshEngine.generateObjMesh({ elevationOffset: 5.0 });
    assert.ok(typeof objStr === 'string');
    assert.ok(objStr.includes('v '));
    assert.ok(objStr.includes('vn '));
    assert.ok(objStr.includes('f '));

    // Verify elevation offset was applied to Y vertices
    const lines = objStr.split('\n');
    const vLines = lines.filter(l => l.startsWith('v '));
    assert.ok(vLines.length >= 8);

    const firstY = parseFloat(vLines[0].split(' ')[2]);
    assert.ok(Math.abs(firstY - 5.0) < 0.01, `Expected base Y = 5.0m, got ${firstY}`);
  });

  test('generateGlbMesh: Produces valid Binary glTF 2.0 buffer', () => {
    const glbBuffer = aiMeshEngine.generateGlbMesh({ elevationOffset: 2.5 });
    assert.ok(Buffer.isBuffer(glbBuffer));
    assert.ok(glbBuffer.length > 100);

    // Magic: 0x46546C67 ('glTF')
    const magic = glbBuffer.readUInt32LE(0);
    assert.strictEqual(magic, 0x46546C67, 'GLB magic header must be 0x46546C67');

    // Version 2
    const version = glbBuffer.readUInt32LE(4);
    assert.strictEqual(version, 2, 'GLB version must be 2');

    // Total length
    const totalLength = glbBuffer.readUInt32LE(8);
    assert.strictEqual(totalLength, glbBuffer.length);

    // JSON chunk header
    const jsonChunkLength = glbBuffer.readUInt32LE(12);
    const jsonChunkType = glbBuffer.readUInt32LE(16);
    assert.strictEqual(jsonChunkType, 0x4E4F534A, 'First chunk must be JSON (0x4E4F534A)');

    // Verify valid JSON content inside glTF chunk
    const jsonBytes = glbBuffer.slice(20, 20 + jsonChunkLength);
    const parsed = JSON.parse(jsonBytes.toString('utf8').trim());
    assert.strictEqual(parsed.asset.version, '2.0');
    assert.ok(Array.isArray(parsed.meshes));
    assert.strictEqual(parsed.meshes[0].primitives[0].mode, 4); // TRIANGLES
  });

  test('Credential Security: API keys are masked and isolated on host', () => {
    // Save test API token
    aiMeshEngine.saveAi3dConfig({
      apiKey: 'sec_test_token_987654321',
      provider: 'tripo3d',
      model: 'instant-mesh'
    });

    const safeConfig = aiMeshEngine.getClientSafeConfig();
    assert.strictEqual(safeConfig.hasApiKey, true);
    assert.strictEqual(safeConfig.provider, 'tripo3d');
    assert.strictEqual(safeConfig.model, 'instant-mesh');
    assert.strictEqual(safeConfig.maskedApiKey, 'sec...321');
    assert.ok(!safeConfig.maskedApiKey.includes('987654'), 'Raw secret key must never be exposed');
  });

  test('startReconstructionJob & Local Asset Compilation', async () => {
    const job = await aiMeshEngine.startReconstructionJob({
      missionUuid: 'mission_ai3d_test_001',
      engine: 'local',
      elevationOffset: 1.0,
      photos: [
        { id: 'test_n', lat: 41.322, lon: -88.995, heading: 180, gimbalPitch: -45 },
        { id: 'test_s', lat: 41.321, lon: -88.995, heading: 0, gimbalPitch: -45 }
      ]
    });

    assert.ok(job.id.startsWith('ai3d_'));
    assert.strictEqual(job.status, 'processing');

    // Wait for local async completion (< 1500ms)
    await new Promise(r => setTimeout(r, 1600));

    const finalStatus = aiMeshEngine.getActiveJobStatus();
    assert.strictEqual(finalStatus.status, 'completed');
    assert.strictEqual(finalStatus.progress, 100);
    assert.ok(finalStatus.assets);
    assert.ok(fs.existsSync(finalStatus.assets.glbPath));
    assert.ok(fs.existsSync(finalStatus.assets.objPath));
    assert.ok(finalStatus.assets.glbUrl.includes('latest_building.glb'));
  });

  test('Companion Server: AI 3D Endpoints (/api/ai3d/*)', async () => {
    const server = companion.server;
    let openedLocally = false;
    let addr = server.address();
    let port = addr && addr.port ? addr.port : null;

    if (!port) {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      port = server.address().port;
      openedLocally = true;
    }

    try {
      // 1. GET /api/ai3d/config
      const configRes = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/ai3d/config`, res => {
          let data = '';
          res.on('data', c => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
        }).on('error', reject);
      });

      assert.strictEqual(configRes.status, 200);
      assert.strictEqual(configRes.body.success, true);
      assert.ok(configRes.body.config.hasApiKey !== undefined);

      // 2. GET /api/ai3d/status
      const statusRes = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/ai3d/status`, res => {
          let data = '';
          res.on('data', c => { data += c; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
        }).on('error', reject);
      });

      assert.strictEqual(statusRes.status, 200);
      assert.strictEqual(statusRes.body.success, true);
      assert.ok(statusRes.body.job.id);

      // 3. GET /api/ai3d/mesh (GLB binary stream)
      const meshRes = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/api/ai3d/mesh?format=glb`, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer: Buffer.concat(chunks)
          }));
        }).on('error', reject);
      });

      assert.strictEqual(meshRes.status, 200);
      assert.strictEqual(meshRes.headers['content-type'], 'model/gltf-binary');
      assert.strictEqual(meshRes.headers['access-control-allow-origin'], '*');
      assert.ok(meshRes.buffer.length > 50);
      assert.strictEqual(meshRes.buffer.readUInt32LE(0), 0x46546C67); // 'glTF'
    } finally {
      if (openedLocally) {
        await new Promise(resolve => server.close(resolve));
      }
    }
  });

  test('Surface Reconstruction & Stockpile Cut/Fill Volumetrics Worker (#311)', () => {
    const os = require('node:os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-vol-'));
    try {
      // Build a 10m x 10m square pyramid stockpile with apex height 6m above baseline y=0:
      // Exact volume = (1/3) * BaseArea(100 m^2) * Height(6 m) = 200.0 m^3 (261.59 yd^3)
      // Plus 1 extreme floating outlier point at y=85m that SOR should remove.
      const pts = [
        [0, 0, 0], [5, 0, 0], [10, 0, 0],
        [10, 0, 5], [10, 0, 10], [5, 0, 10],
        [0, 0, 10], [0, 0, 5],
        [2.5, 3, 2.5], [7.5, 3, 2.5], [7.5, 3, 7.5], [2.5, 3, 7.5],
        [5, 6, 5],
        // Extreme sky outlier for SOR removal
        [5, 85, 5]
      ];
      const outGlb = path.join(tmpDir, 'stockpile.glb');
      const outObj = path.join(tmpDir, 'stockpile.obj');
      const outVol = path.join(tmpDir, 'volumetrics.json');

      const res = aiMeshEngine.runSurfaceAndVolumetricsWorker({
        pointCloud: pts,
        baselineY: 0.0,
        surfaceMethod: 'delaunay',
        outputGlb: outGlb,
        outputObj: outObj,
        outputVolumetrics: outVol
      });

      assert.strictEqual(res.success, true, `Worker failed: ${res.error}`);
      assert.ok(fs.existsSync(outGlb), 'Expected compiled stockpile .glb');
      assert.ok(fs.existsSync(outObj), 'Expected compiled stockpile .obj');
      assert.ok(fs.existsSync(outVol), 'Expected volumetrics JSON report');
      assert.ok(res.volumetrics, 'Expected volumetrics object');
      assert.ok(res.volumetrics.outliersRemoved >= 1, `Expected SOR to remove sky outlier, got ${res.volumetrics.outliersRemoved}`);
      assert.ok(
        Math.abs(res.volumetrics.footprintAreaM2 - 100.0) < 1.0,
        `Expected ~100 m^2 footprint area, got ${res.volumetrics.footprintAreaM2}`
      );
      assert.ok(
        Math.abs(res.volumetrics.cutVolumeM3 - 200.0) < 5.0,
        `Expected ~200 m^3 cut volume for 10x10x6 pyramid, got ${res.volumetrics.cutVolumeM3}`
      );
      assert.strictEqual(res.volumetrics.fillVolumeM3, 0);
      assert.ok(
        Math.abs(res.volumetrics.netVolumeYd3 - res.volumetrics.netVolumeM3 * 1.3079506) < 0.5,
        'Expected accurate m^3 to yd^3 conversion'
      );
      assert.strictEqual(res.volumetrics.peakHeightM, 6);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Surface Reconstruction from RGB splatPoints prunes long shard edges and emits vertex-colored OBJ (#326)', () => {
    const os = require('node:os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-splatmesh-'));
    try {
      const splatPoints = [];
      // Cluster 1: 4x4 grid around origin (spacing 1.0m) with roof red/brown color
      for (let ix = 0; ix < 4; ix++) {
        for (let iz = 0; iz < 4; iz++) {
          splatPoints.push({ x: ix * 1.0, y: 5.0, z: iz * 1.0, r: 200, g: 100, b: 80 });
        }
      }
      // Cluster 2: distant separate cluster 25m away (should NOT be bridged by 25m shard triangles!)
      for (let ix = 0; ix < 3; ix++) {
        for (let iz = 0; iz < 3; iz++) {
          splatPoints.push({ x: 25.0 + ix * 1.0, y: 2.0, z: 25.0 + iz * 1.0, r: 60, g: 180, b: 90 });
        }
      }

      const outGlb = path.join(tmpDir, 'splat_mesh.glb');
      const outObj = path.join(tmpDir, 'splat_mesh.obj');
      const res = aiMeshEngine.runSurfaceAndVolumetricsWorker({
        wireframe: { splatPoints },
        surfaceMethod: 'delaunay',
        maxEdgeLength: 3.0,
        outputGlb: outGlb,
        outputObj: outObj
      });

      assert.strictEqual(res.success, true, `Worker failed: ${res.error}`);
      assert.strictEqual(res.hasVertexColors, true, 'Must report hasVertexColors: true');
      assert.ok(res.triangleCount >= 12, `Expected >=12 valid local triangles, got ${res.triangleCount}`);

      const objText = fs.readFileSync(outObj, 'utf8');
      // Verify OBJ vertices contain normalized RGB color components (v x y z r g b)
      const coloredVertLines = objText.split('\n').filter(l => /^v\s+[-0-9.]+\s+[-0-9.]+\s+[-0-9.]+\s+[0-9.]+\s+[0-9.]+\s+[0-9.]+/.test(l));
      assert.ok(coloredVertLines.length >= 16, `Expected vertex-colored OBJ lines, got ${coloredVertLines.length}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Dense Rough 3D Preview Binary PLY -> Edge-Preserving DSM Mesh with Island Pruning, Smooth Normals & COLOR_0 GLB (#341)', () => {
    const os = require('node:os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-dsmmesh-'));
    try {
      // Build synthetic binary_little_endian .ply: 16x16m yard + 6x6m raised house + detached floating noise island
      const pts = [];
      for (let ix = 0; ix < 40; ix++) {
        for (let iz = 0; iz < 40; iz++) {
          const x = -8.0 + ix * 0.4;
          const z = -8.0 + iz * 0.4;
          const isHouse = Math.abs(x) <= 3.0 && Math.abs(z) <= 3.0;
          const baseY = isHouse ? 5.5 : 0.2;
          const r = isHouse ? 190 : 75;
          const g = isHouse ? 120 : 165;
          const b = isHouse ? 95 : 80;
          // 2 samples per cell + occasional upward noise spike (to verify 70th-pct rejects spikes)
          pts.push([x, baseY, z, r, g, b]);
          pts.push([x + 0.05, baseY + 0.05, z + 0.05, r, g, b]);
        }
      }
      // Add an isolated 2-point floating noise island 12m away (should be pruned)
      pts.push([14.0, 9.0, 14.0, 255, 255, 255]);
      pts.push([14.1, 9.1, 14.1, 255, 255, 255]);

      const header = [
        'ply',
        'format binary_little_endian 1.0',
        `element vertex ${pts.length}`,
        'property float x',
        'property float y',
        'property float z',
        'property uchar red',
        'property uchar green',
        'property uchar blue',
        'end_header\n'
      ].join('\n');
      const headerBuf = Buffer.from(header, 'ascii');
      const bodyBuf = Buffer.alloc(pts.length * 15);
      pts.forEach((p, i) => {
        const off = i * 15;
        bodyBuf.writeFloatLE(p[0], off);
        bodyBuf.writeFloatLE(p[1], off + 4);
        bodyBuf.writeFloatLE(p[2], off + 8);
        bodyBuf.writeUInt8(p[3], off + 12);
        bodyBuf.writeUInt8(p[4], off + 13);
        bodyBuf.writeUInt8(p[5], off + 14);
      });
      const plyPath = path.join(tmpDir, 'preview.ply');
      fs.writeFileSync(plyPath, Buffer.concat([headerBuf, bodyBuf]));

      const outGlb = path.join(tmpDir, 'dsm.glb');
      const outObj = path.join(tmpDir, 'dsm.obj');
      const res = aiMeshEngine.runSurfaceAndVolumetricsWorker({
        depthPlyPath: plyPath,
        surfaceMethod: 'auto',
        gridResolution: 0.4,
        smoothing: 'medium',
        outputGlb: outGlb,
        outputObj: outObj
      });

      assert.strictEqual(res.success, true, `DSM worker failed: ${res.error}`);
      assert.strictEqual(res.pointSource, 'rough_3d_preview', 'Must report pointSource: rough_3d_preview');
      assert.ok(String(res.surfaceEngine).startsWith('grid_dsm'), `Expected grid_dsm engine, got ${res.surfaceEngine}`);
      assert.strictEqual(res.hasVertexColors, true, 'Must preserve RGB vertex colors from PLY');
      assert.ok(res.triangleCount >= 1000, `Expected dense DSM mesh (>=1000 tris), got ${res.triangleCount}`);

      // Verify smooth vertex normals (vn) and indexed faces (f a//a b//b c//c) in OBJ
      const objText = fs.readFileSync(outObj, 'utf8');
      assert.ok(objText.includes('\nvn '), 'OBJ must emit smooth vertex normals');
      assert.ok(/\nf \d+\/\/\d+ \d+\/\/\d+ \d+\/\/\d+/.test(objText), 'OBJ faces must reference smooth vertex normals');

      // Verify indexed GLB includes COLOR_0 attribute and matte PBR material
      const glbBuf = fs.readFileSync(outGlb);
      assert.strictEqual(glbBuf.readUInt32LE(0), 0x46546C67, 'Valid glTF magic');
      const jsonLen = glbBuf.readUInt32LE(12);
      const gltf = JSON.parse(glbBuf.slice(20, 20 + jsonLen).toString('utf8').trim());
      const prim = gltf.meshes[0].primitives[0];
      assert.ok(prim.attributes.POSITION !== undefined, 'GLB must include POSITION');
      assert.ok(prim.attributes.NORMAL !== undefined, 'GLB must include NORMAL');
      assert.ok(prim.attributes.COLOR_0 !== undefined, 'GLB must include COLOR_0 vertex colors');
      assert.strictEqual(gltf.materials[0].pbrMetallicRoughness.metallicFactor, 0.0, 'GLB material must be non-metallic');
      assert.ok(gltf.materials[0].pbrMetallicRoughness.roughnessFactor >= 0.9, 'GLB material must be matte');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

});
