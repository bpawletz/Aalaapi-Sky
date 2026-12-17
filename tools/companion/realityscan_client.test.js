/**
 * tools/companion/realityscan_client.test.js
 * Unit tests for Epic Games RealityScan Desktop Integration Client (Issue #377)
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const rsClient = require('./realityscan_client.js');

function makeTempDir(prefix = 'aalaapi-rs-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('RealityScan Client (Issue #377)', () => {
  let tmpRoot;

  beforeEach(() => {
    tmpRoot = makeTempDir();
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {}
  });

  it('persists config safely and masks remote tokens for browser clients', () => {
    const scratchCfg = path.join(tmpRoot, 'scratch_cfg.json');
    const userCfg = path.join(tmpRoot, 'user_cfg.json');
    const opts = { scratchConfigPath: scratchCfg, userConfigPath: userCfg, ignoreEnv: true, skipUserConfig: true };

    const saved = rsClient.saveRealityScanConfig({
      transport: 'remote',
      executionMode: 'headless',
      preset: 'high-detail-glb',
      executablePath: '/opt/RealityScan/RealityScan',
      remoteUrl: '192.168.1.50:8080/',
      remoteToken: 'rs_secret_token_999',
      excludeQuarantined: true,
      includeGcpList: true
    }, opts);

    assert.equal(saved.transport, 'remote');
    assert.equal(saved.executionMode, 'headless');
    assert.equal(saved.preset, 'high-detail-glb');
    assert.equal(saved.remoteUrl, 'http://192.168.1.50:8080');
    assert.equal(saved.hasRemoteToken, true);
    assert.equal(saved.maskedRemoteToken, 'rs_...999');
    assert.equal('remoteToken' in saved, false, 'Raw remote token must never be returned in client-safe config');

    const cleared = rsClient.saveRealityScanConfig({ clearRemoteToken: true }, opts);
    assert.equal(cleared.hasRemoteToken, false);
    assert.equal(cleared.maskedRemoteToken, '');
  });

  it('filters out quarantined photos when resolving clean mission photos', () => {
    const archivesDir = path.join(tmpRoot, 'archives');
    const missionUuid = 'mission_test_001';
    const rawDir = path.join(archivesDir, missionUuid, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });

    const p1 = path.join(rawDir, 'DJI_0001.JPG');
    const p2 = path.join(rawDir, 'DJI_0002.JPG');
    const p3 = path.join(rawDir, 'DJI_0003.JPG');
    fs.writeFileSync(p1, 'jpeg1');
    fs.writeFileSync(p2, 'jpeg2');
    fs.writeFileSync(p3, 'jpeg3');

    fs.writeFileSync(
      path.join(archivesDir, missionUuid, 'inspection_manifest.json'),
      JSON.stringify({
        photos: [
          { filename: 'DJI_0001.JPG', quarantined: false, includedIn3d: true },
          { filename: 'DJI_0002.JPG', quarantined: true, includedIn3d: false },
          { filename: 'DJI_0003.JPG', quarantined: false, includedIn3d: true }
        ]
      })
    );

    const resClean = rsClient.resolveCleanMissionPhotos(missionUuid, {
      archivesRootDir: archivesDir,
      excludeQuarantined: true
    });
    assert.equal(resClean.photos.length, 2);
    assert.equal(resClean.quarantinedSkipped, 1);
    assert.deepEqual(resClean.photos.map(p => p.filename), ['DJI_0001.JPG', 'DJI_0003.JPG']);

    const resAll = rsClient.resolveCleanMissionPhotos(missionUuid, {
      archivesRootDir: archivesDir,
      excludeQuarantined: false
    });
    assert.equal(resAll.photos.length, 3);
    assert.equal(resAll.quarantinedSkipped, 0);
  });

  it('converts OpenDroneMap gcp_list.txt into RealityScan CSV and XML settings', () => {
    const sampleGcp = [
      'EPSG:4326',
      '-88.995000 41.321500 185.20 1200.5 850.2 DJI_0001.JPG GCP_01',
      '-88.995000 41.321500 185.20 1240.0 870.1 DJI_0002.JPG GCP_01',
      '-88.994200 41.321900 186.10 2100.3 910.4 DJI_0002.JPG GCP_02'
    ].join('\n');

    const converted = rsClient.convertOdmGcpListToRealityScan(sampleGcp);
    assert.ok(converted);
    assert.equal(converted.gcpCount, 2);
    assert.equal(converted.observationCount, 3);
    assert.ok(converted.csvContent.includes('Name,Lon,Lat,Alt'));
    assert.ok(converted.csvContent.includes('GCP_01,-88.99500000,41.32150000,185.200'));
    assert.ok(converted.settingsXml.includes('EPSG:4326'));
  });

  it('builds .rscmd command lists for interactive open-only and headless normal-glb-ortho presets', () => {
    const photos = [{ filePath: '/tmp/DJI_0001.JPG' }, { filePath: '/tmp/DJI_0002.JPG' }];

    const interactiveCmds = rsClient.buildRealityScanCommandList({
      preset: 'open-only',
      executionMode: 'interactive',
      photos,
      projectFilePath: '/tmp/project.rsproj'
    });
    assert.ok(interactiveCmds.includes('-newScene'));
    assert.ok(interactiveCmds.some(c => c.includes('-add "/tmp/DJI_0001.JPG"')));
    assert.ok(interactiveCmds.some(c => c.includes('-save "/tmp/project.rsproj"')));
    assert.equal(interactiveCmds.includes('-align'), false);
    assert.equal(interactiveCmds.includes('-quit'), false, 'Interactive GUI handoff must not quit');

    const headlessCmds = rsClient.buildRealityScanCommandList({
      preset: 'normal-glb-ortho',
      executionMode: 'headless',
      photos,
      gcpCsvPath: '/tmp/gcps.csv',
      gcpXmlPath: '/tmp/gcps.xml',
      projectFilePath: '/tmp/project.rsproj',
      glbOutputPath: '/tmp/model.glb',
      orthoOutputPath: '/tmp/orthophoto.tif',
      dsmOutputPath: '/tmp/dsm.tif'
    });
    assert.ok(headlessCmds.some(c => c.startsWith('-importGroundControlPoints')));
    assert.ok(headlessCmds.includes('-align'));
    assert.ok(headlessCmds.includes('-calculateNormalModel'));
    assert.ok(headlessCmds.includes('-calculateTexture'));
    assert.ok(headlessCmds.includes('-exportModel "AalaapiModel" "/tmp/model.glb"'), 'Default -exportModel must omit synthetic XML params to avoid [err:5637]');
    assert.ok(headlessCmds.includes('-calculateOrthoProjection'));
    assert.equal(headlessCmds.some(c => c.startsWith('-exportOrthoProjection')), false, 'Must not emit -exportOrthoProjection without a real params.xml (avoids [err:7150])');
    assert.equal(headlessCmds[headlessCmds.length - 1], '-quit');

    const withOrthoXml = rsClient.buildRealityScanCommandList({
      preset: 'normal-glb-ortho',
      executionMode: 'headless',
      photos,
      orthoOutputPath: '/tmp/orthophoto.tif',
      orthoExportXmlPath: '/tmp/real_ortho_params.xml'
    });
    assert.ok(withOrthoXml.includes('-exportOrthoProjection "Ortho projection 1" "/tmp/orthophoto.tif" "/tmp/real_ortho_params.xml"'));
  });

  it('parses RealityScan stdout progress lines cleanly', () => {
    const p1 = rsClient.parseRealityScanProgressLine('Aligning images... 35%');
    assert.equal(p1.progress, 35);
    assert.equal(p1.stage, 'Aligning camera poses...');

    const p2 = rsClient.parseRealityScanProgressLine('Exporting model 100 %');
    assert.equal(p2.progress, 100);
    assert.equal(p2.stage, 'Exporting deliverables...');
  });

  it('executes a mocked headless local CLI run and indexes .rsproj, .glb, ortho, and dsm deliverables', async () => {
    const archivesDir = path.join(tmpRoot, 'archives');
    const missionUuid = 'mission_headless_01';
    const rawDir = path.join(archivesDir, missionUuid, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), 'imgdata');

    const progressEvents = [];
    const logEvents = [];

    const fakeSpawn = (exe, args, opts) => {
      assert.ok(args.includes('-headless'));
      assert.ok(args.includes('-execRSCMD'), 'Must invoke RealityScan with -execRSCMD (not -exec)');
      assert.equal(args.includes('-exec'), false, 'Must never pass invalid -exec flag');
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 4242;
      child.kill = () => {};

      setImmediate(() => {
        child.stdout.emit('data', Buffer.from('Aligning images 40%\nReconstructing mesh 75%\n'));
        // Simulate exported deliverables inside runDir (opts.cwd)
        fs.writeFileSync(path.join(opts.cwd, 'project.rsproj'), 'RSPROJ');
        fs.writeFileSync(path.join(opts.cwd, 'model.glb'), 'glTF');
        fs.writeFileSync(path.join(opts.cwd, 'orthophoto.tif'), 'II*\x00');
        fs.writeFileSync(path.join(opts.cwd, 'dsm.tif'), 'II*\x00');
        child.emit('close', 0);
      });
      return child;
    };

    const result = await rsClient.submitRealityScanTask(
      {
        missionUuid,
        missionName: 'Test Survey',
        archivesRootDir: archivesDir,
        hostBase: 'http://127.0.0.1:8765',
        transport: 'local',
        executionMode: 'headless',
        preset: 'normal-glb-ortho'
      },
      (p) => progressEvents.push(p),
      (l) => logEvents.push(l),
      { spawnFn: fakeSpawn }
    );

    assert.equal(result.success, true);
    assert.equal(result.mode, 'headless');
    assert.ok(result.deliverables.project?.exists);
    assert.ok(result.deliverables.texturedModelGlb?.exists);
    assert.ok(result.deliverables.orthophoto?.exists);
    assert.ok(result.deliverables.dsm?.exists);
    assert.ok(result.deliverables.commandScript?.exists);
    assert.ok(progressEvents.some(p => p.progress === 40));
    assert.ok(progressEvents.some(p => p.progress === 100));
    assert.ok(logEvents.length > 0);

    const runs = rsClient.listMissionRealityScanRuns(missionUuid, archivesDir, { hostBase: 'http://127.0.0.1:8765' });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].deliverables.texturedModelGlb.filename, 'model.glb');
  });

  it('dispatches command batches to a mocked Remote Command Plugin REST endpoint', async () => {
    const archivesDir = path.join(tmpRoot, 'archives');
    const missionUuid = 'mission_remote_01';
    const rawDir = path.join(archivesDir, missionUuid, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), 'imgdata');

    let capturedUrl = null;
    let capturedBody = null;
    let capturedHeaders = null;

    const fakeHttp = async (url, opts) => {
      capturedUrl = url;
      capturedBody = opts.body;
      capturedHeaders = opts.headers;
      return { statusCode: 200, ok: true, json: { accepted: true, remoteJobId: 'rem_123' } };
    };

    const res = await rsClient.submitRealityScanTask(
      {
        missionUuid,
        archivesRootDir: archivesDir,
        transport: 'remote',
        remoteUrl: 'http://10.0.0.25:8080',
        remoteToken: 'tok_abc',
        executionMode: 'headless',
        preset: 'draft-glb'
      },
      null,
      null,
      { httpJsonRequest: fakeHttp }
    );

    assert.equal(res.success, true);
    assert.equal(res.mode, 'remote');
    assert.equal(capturedUrl, 'http://10.0.0.25:8080/node/command');
    assert.equal(capturedHeaders.Authorization, 'Bearer tok_abc');
    assert.equal(capturedBody.preset, 'draft-glb');
    assert.ok(Array.isArray(capturedBody.commands) && capturedBody.commands.includes('-calculatePreviewModel'));
  });

  it('auto-detects versioned RealityScan_2.2 folders across custom drives and Epic Launcher manifests', () => {
    const fakeDriveRoot = path.join(tmpRoot, 'Epic Games');
    const v20 = path.join(fakeDriveRoot, 'RealityScan_2.0');
    const v22 = path.join(fakeDriveRoot, 'RealityScan_2.2');
    fs.mkdirSync(v20, { recursive: true });
    fs.mkdirSync(v22, { recursive: true });
    fs.writeFileSync(path.join(v20, 'RealityScan.exe'), 'old');
    fs.writeFileSync(path.join(v22, 'RealityScan.exe'), 'new');

    const detFolder = rsClient.detectRealityScanExecutable('', [], {
      manifestsDir: '',
      scanRoots: [fakeDriveRoot]
    });
    assert.equal(detFolder.found, true);
    assert.equal(detFolder.executablePath, path.join(v22, 'RealityScan.exe'));

    const manifestsDir = path.join(tmpRoot, 'Manifests');
    const customDir = path.join(tmpRoot, 'CustomRS');
    fs.mkdirSync(manifestsDir, { recursive: true });
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(path.join(customDir, 'RealityScan.exe'), 'manifest_bin');
    fs.writeFileSync(
      path.join(manifestsDir, 'rs.item'),
      JSON.stringify({
        DisplayName: 'RealityScan',
        InstallLocation: customDir,
        LaunchExecutable: 'RealityScan.exe'
      })
    );

    const detManifest = rsClient.detectRealityScanExecutable('', [], {
      manifestsDir,
      scanRoots: []
    });
    assert.equal(detManifest.found, true);
    assert.equal(detManifest.executablePath, path.join(customDir, 'RealityScan.exe'));
  });

  it('resumes an existing .rsproj for zero-recompute export and adds only newly imported delta photos (Issue #378)', async () => {
    const archivesDir = path.join(tmpRoot, 'archives');
    const missionUuid = 'mission_resume_01';
    const rawDir = path.join(archivesDir, missionUuid, 'raw');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), 'img1');
    fs.writeFileSync(path.join(rawDir, 'DJI_0002.JPG'), 'img2');

    // 1. Fresh run creates project.rsproj with 2 photos
    const fakeSpawn = (exe, args, opts) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 7777;
      child.kill = () => {};
      setImmediate(() => {
        fs.writeFileSync(path.join(opts.cwd, 'project.rsproj'), 'RSPROJ_SAVED');
        fs.writeFileSync(path.join(opts.cwd, 'model.glb'), 'glTF');
        child.emit('close', 0);
      });
      return child;
    };

    const first = await rsClient.submitRealityScanTask(
      {
        missionUuid,
        archivesRootDir: archivesDir,
        transport: 'local',
        executionMode: 'headless',
        preset: 'normal-glb-ortho'
      },
      null,
      null,
      { spawnFn: fakeSpawn }
    );
    assert.equal(first.success, true);
    assert.equal(first.manifest.resumeAction, 'fresh');

    const resumable = rsClient.findLatestResumableProject(missionUuid, archivesDir);
    assert.ok(resumable);
    assert.equal(resumable.runId, first.manifest.runId);
    assert.deepEqual(resumable.photoFilenames, ['DJI_0001.JPG', 'DJI_0002.JPG']);

    // 2. Resume with NO new photos -> export-only (-load, NO -newScene, NO -add, NO -align)
    const resumeExport = await rsClient.submitRealityScanTask(
      {
        missionUuid,
        archivesRootDir: archivesDir,
        transport: 'local',
        executionMode: 'headless',
        preset: 'normal-glb-ortho',
        resumeMode: 'resume'
      },
      null,
      null,
      { spawnFn: fakeSpawn }
    );
    assert.equal(resumeExport.manifest.resumeAction, 'export-only');
    assert.equal(resumeExport.manifest.runId, first.manifest.runId);
    const exportScript = fs.readFileSync(resumeExport.manifest.rscmdPath, 'utf8');
    assert.ok(exportScript.includes('-load "'), 'Resume export must use -load');
    assert.equal(exportScript.includes('-newScene'), false, 'Resume export must not emit -newScene');
    assert.equal(exportScript.includes('-add '), false, 'Resume export with 0 new photos must not emit -add');
    assert.equal(exportScript.includes('-align'), false, 'Resume export with 0 new photos must not re-align');
    assert.ok(exportScript.includes('-exportModel "AalaapiModel"'));

    // 3. Add a 3rd photo -> Resume automatically switches to delta-add and ONLY adds DJI_0003.JPG
    fs.writeFileSync(path.join(rawDir, 'DJI_0003.JPG'), 'img3');
    const resumeDelta = await rsClient.submitRealityScanTask(
      {
        missionUuid,
        archivesRootDir: archivesDir,
        transport: 'local',
        executionMode: 'headless',
        preset: 'normal-glb-ortho',
        resumeMode: 'resume'
      },
      null,
      null,
      { spawnFn: fakeSpawn }
    );
    assert.equal(resumeDelta.manifest.resumeAction, 'delta-add');
    assert.equal(resumeDelta.manifest.deltaPhotoCount, 1);
    const deltaScript = fs.readFileSync(resumeDelta.manifest.rscmdPath, 'utf8');
    assert.ok(deltaScript.includes('-load "'), 'Delta resume must use -load');
    assert.equal(deltaScript.includes('DJI_0001.JPG'), false, 'Delta resume must NOT re-add DJI_0001.JPG');
    assert.equal(deltaScript.includes('DJI_0002.JPG'), false, 'Delta resume must NOT re-add DJI_0002.JPG');
    assert.ok(deltaScript.includes('DJI_0003.JPG'), 'Delta resume must -add newly imported DJI_0003.JPG');
    assert.ok(deltaScript.includes('-align'), 'Delta resume must re-align after adding delta photos');
  });

  it('buildRealityScanCommandList emits official Dual-Pass inpMeshing/inpTexturing CLI sequence and resolves archived/folder geometry photos (Issue #399)', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-rs-dual-'));
    const blueHourDir = path.join(tmpRoot, 'blue_hour');
    const archivesDir = path.join(tmpRoot, 'archives');
    const archRawDir = path.join(archivesDir, 'mission_blue_hour', 'raw');
    fs.mkdirSync(blueHourDir, { recursive: true });
    fs.mkdirSync(archRawDir, { recursive: true });
    fs.writeFileSync(path.join(blueHourDir, 'BH_001.JPG'), 'bh1');
    fs.writeFileSync(path.join(blueHourDir, 'BH_002.JPG'), 'bh2');
    fs.writeFileSync(path.join(archRawDir, 'ARC_001.JPG'), 'a1');

    // 1. listArchivedMissionsWithPhotos finds archived missions
    const missions = rsClient.listArchivedMissionsWithPhotos(archivesDir);
    assert.equal(missions.length, 1);
    assert.equal(missions[0].missionUuid, 'mission_blue_hour');
    assert.equal(missions[0].photoCount, 1);

    // 2. resolveGeometryPassPhotos from custom folder deduplicates against active photos
    const activePhotos = [
      { filename: 'NIGHT_001.JPG', filePath: path.join(tmpRoot, 'NIGHT_001.JPG') },
      { filename: 'BH_002.JPG', filePath: path.join(blueHourDir, 'BH_002.JPG') }
    ];
    const resolvedFolder = rsClient.resolveGeometryPassPhotos(
      { enabled: true, mode: 'mesh-day-tex-night', geometryFolderPath: blueHourDir },
      { activePhotos }
    );
    assert.equal(resolvedFolder.photos.length, 1, 'Must deduplicate BH_002.JPG already in active photos');
    assert.equal(resolvedFolder.photos[0].filename, 'BH_001.JPG');

    // 3. buildRealityScanCommandList emits exact Dual-Pass CLI flags for mesh-day-tex-night
    const cmds = rsClient.buildRealityScanCommandList({
      preset: 'normal-glb-ortho',
      executionMode: 'interactive',
      photos: [{ filename: 'NIGHT_001.JPG', filePath: 'C:/night/NIGHT_001.JPG' }],
      geometryPhotos: [{ filename: 'BH_001.JPG', filePath: 'C:/blue/BH_001.JPG' }],
      dualPassMode: 'mesh-day-tex-night',
      projectFilePath: 'C:/out/project.rsproj'
    });
    assert.ok(cmds.includes('-add "C:/blue/BH_001.JPG"'));
    assert.ok(cmds.includes('-selectAllImages'));
    assert.ok(cmds.includes('-editInputSelection "inpMeshing=true"'));
    assert.ok(cmds.includes('-editInputSelection "inpTexturing=false"'));
    assert.ok(cmds.includes('-deselectAllImages'));
    assert.ok(cmds.includes('-add "C:/night/NIGHT_001.JPG"'));
    assert.ok(cmds.includes('-selectImage "C:/night/NIGHT_001.JPG"'));
    assert.ok(cmds.includes('-editInputSelection "inpMeshing=false"'));
    assert.ok(cmds.includes('-editInputSelection "inpTexturing=true"'));
    assert.ok(cmds.includes('-align'));
    assert.ok(cmds.includes('-calculateNormalModel'));
    assert.ok(cmds.includes('-calculateTexture'));
  });

  it('resolveGeometryPassPhotos resolves bracketed archive folder names and photos/raw layout (Issue #400)', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-rs-bracket-'));
    const archivesDir = path.join(tmpRoot, 'archives');
    const bracketMission = 'mission_2026-12-10_[17-29-43]';
    const nestedRawDir = path.join(archivesDir, bracketMission, 'photos', 'raw');
    fs.mkdirSync(nestedRawDir, { recursive: true });
    fs.writeFileSync(path.join(nestedRawDir, 'DJI_0200_D.JPG'), 'img-blue-1');
    fs.writeFileSync(path.join(nestedRawDir, 'DJI_0201_D.JPG'), 'img-blue-2');

    const listed = rsClient.listArchivedMissionsWithPhotos(archivesDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].missionUuid, bracketMission);
    assert.equal(listed[0].photoCount, 2);

    const resolvedArchive = rsClient.resolveGeometryPassPhotos(
      { enabled: true, mode: 'mesh-day-tex-night', geometryMissionUuid: bracketMission },
      { archivesRootDir: archivesDir, activePhotos: [] }
    );
    assert.equal(resolvedArchive.photos.length, 2, 'Must resolve photos inside bracketed mission/photos/raw/');

    // Also works if user passes the mission root folder as Custom Local Folder
    const resolvedRootFolder = rsClient.resolveGeometryPassPhotos(
      { enabled: true, mode: 'mesh-day-tex-night', geometryFolderPath: path.join(archivesDir, bracketMission) },
      { activePhotos: [] }
    );
    assert.equal(resolvedRootFolder.photos.length, 2, 'Custom folder mode must auto-descend into photos/raw/');
  });

  it('buildRealityScanCommandList emits 0.05 fallback inpImageColorsWeight and stops after -align/-save when dualPassPauseAfterAlign is enabled (Issue #402)', () => {
    const cmds = rsClient.buildRealityScanCommandList({
      preset: 'normal-glb-ortho',
      executionMode: 'interactive',
      photos: [{ filename: 'NIGHT_001.JPG', filePath: 'C:/night/NIGHT_001.JPG' }],
      geometryPhotos: [{ filename: 'DAY_001.JPG', filePath: 'C:/day/DAY_001.JPG' }],
      dualPassMode: 'mesh-day-tex-night-fallback',
      dualPassPauseAfterAlign: true,
      projectFilePath: 'C:/out/project.rsproj'
    });
    assert.ok(cmds.includes('-editInputSelection "inpImageColorsWeight=0.05"'), 'Geometry pass must use 0.05 fallback texture weight');
    assert.ok(cmds.includes('-editInputSelection "inpImageColorsWeight=1"'), 'Night pass must use 1.0 primary texture weight');
    assert.ok(cmds.includes('-set "sfmMaxFeaturesPerImage=80000"'), 'Dual-Pass must boost SIFT feature budget');
    assert.ok(cmds.includes('-align'), 'Must run -align before pausing');
    assert.ok(cmds.includes('-save "C:/out/project.rsproj"'), 'Must save project before pausing');
    assert.equal(cmds.includes('-calculateNormalModel'), false, 'Pause after align must stop before meshing');
    assert.equal(cmds.includes('-calculateTexture'), false, 'Pause after align must stop before texturing');
  });
});
