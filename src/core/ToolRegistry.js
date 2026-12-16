const FLIGHT_TOOLS = {
  'single': {
    id: 'single',
    label: '2D Grid',
    category: 'photogrammetry',
    icon: 'single',
    shortcut: '1',
    description: '2D Nadir Grid orthomosaic mapping pattern',
    propertyGroups: ['geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'double': {
    id: 'double',
    label: 'Double Grid',
    category: 'splats',
    icon: 'double',
    shortcut: '2',
    description: '3D Splat crosshatch double-grid pattern',
    propertyGroups: ['geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'target-splat': {
    id: 'target-splat',
    label: 'Target Splat',
    category: 'splats',
    icon: 'target-splat',
    shortcut: 'T',
    description: 'Target-Aware Oblique Grid with 3D Frustum Culling & Smart Trimming',
    propertyGroups: ['geometry', 'target-splat-geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'orbit': {
    id: 'orbit',
    label: 'Orbit',
    category: 'inspection',
    icon: 'orbit',
    shortcut: '3',
    description: '3D Object circular orbit pattern',
    propertyGroups: ['orbit-geometry', 'speed', 'altitude', 'camera']
  },
  'multi-orbit': {
    id: 'multi-orbit',
    label: 'Multi-Orbit',
    category: 'inspection',
    icon: 'multi-orbit',
    shortcut: '4',
    description: '3D Object multi-tiered orbit pattern',
    propertyGroups: ['multi-orbit-geometry', 'speed', 'altitude', 'camera']
  },
  'tower': {
    id: 'tower',
    label: 'Tower',
    category: 'inspection',
    icon: 'tower',
    shortcut: 'W',
    description: '3D Tower Structure Vertical/Horizontal Inspection Pattern',
    propertyGroups: ['tower-geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'vertical-facade': {
    id: 'vertical-facade',
    label: 'Vertical Facade',
    category: 'inspection',
    icon: 'vertical-facade',
    shortcut: 'V',
    description: 'Vertical Facade Grid for planar infrastructure inspection (dams, bridge pylons, building facades)',
    propertyGroups: ['vertical-facade-geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'house-front-overhang': {
    id: 'house-front-overhang',
    label: 'House Overhangs',
    category: 'inspection',
    icon: 'house-front-overhang',
    shortcut: 'O',
    description: '3-Pass Residential House Front & Under-Overhang / Soffit capture with cross-yaw garage offset & corner wrap-around for holiday lights & 3D modeling',
    propertyGroups: ['house-overhang-geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'continuous-helix': {
    id: 'continuous-helix',
    label: 'Continuous Helix',
    category: 'inspection',
    icon: 'continuous-helix',
    shortcut: 'X',
    description: 'Continuous Helix / Spiral corkscrew ascent/descent for smooth cinematic inspection of vertical structures',
    propertyGroups: ['continuous-helix-geometry', 'altitude', 'speed', 'camera']
  },
  'star-pass': {
    id: 'star-pass',
    label: 'Star Pass',
    category: 'inspection',
    icon: 'star-pass',
    shortcut: 'K',
    description: 'Cross-Hatch / Star Pass multi-angle diametrical passes over a central POI with convergent look-down tracking',
    propertyGroups: ['star-pass-geometry', 'altitude', 'speed', 'camera']
  },
  'photo-sphere': {
    id: 'photo-sphere',
    label: '360 Pano',
    category: 'panoramic',
    icon: 'photo-sphere',
    shortcut: 'S',
    description: '360° Equirectangular Photo Sphere panorama sequence (static position with yaw & gimbal pitch sequence)',
    propertyGroups: ['photo-sphere-geometry', 'altitude', 'speed']
  },
  'hyperlapse': {
    id: 'hyperlapse',
    label: 'Hyperlapse',
    category: 'cinematic',
    icon: 'hyperlapse',
    shortcut: 'H',
    description: 'Moving time-lapse flight pattern with continuous interval photo capture and dynamic gimbal/heading sweep',
    propertyGroups: ['hyperlapse-geometry', 'altitude', 'speed', 'camera']
  },
  'grid-orbit-combo': {
    id: 'grid-orbit-combo',
    label: 'Hybrid Combo',
    category: 'hybrid',
    icon: 'grid-orbit-combo',
    shortcut: '5',
    description: '2D Grid + Circular Orbit hybrid pattern',
    propertyGroups: ['geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'grid-multi-orbit-combo': {
    id: 'grid-multi-orbit-combo',
    label: 'Multi-Hybrid',
    category: 'hybrid',
    icon: 'grid-multi-orbit-combo',
    shortcut: '6',
    description: '2D Grid + Multi-Tiered Orbit hybrid pattern',
    propertyGroups: ['geometry', 'overlaps', 'altitude', 'speed', 'camera']
  },
  'road-following': {
    id: 'road-following',
    label: 'Road Follow',
    category: 'corridor',
    icon: 'road-following',
    shortcut: 'R',
    description: 'Road following with offset flight paths',
    propertyGroups: ['road-geometry', 'altitude', 'speed', 'camera']
  },
  'corridor': {
    id: 'corridor',
    label: 'Corridor Mapping',
    category: 'corridor',
    icon: 'road-following',
    shortcut: 'C',
    description: 'Multi-pass corridor mapping along complex linear features with overshoot turns and miter smoothing',
    propertyGroups: ['corridor-geometry', 'altitude', 'speed', 'camera']
  },
  'freeform': {
    id: 'freeform',
    label: 'Freeform',
    category: 'manual',
    icon: 'freeform',
    shortcut: 'F',
    description: 'Freeform flight plan with manual waypoints',
    propertyGroups: ['freeform-actions', 'altitude', 'speed', 'camera']
  },
  'exclusion-box': {
    id: 'exclusion-box',
    label: 'Exclusion (Box)',
    category: 'safety',
    icon: 'exclusion-box',
    shortcut: 'E',
    description: '3D Exclusion Zone rectangular boundary',
    propertyGroups: ['geometry', 'exclusion-altitude']
  },
  'exclusion-freeform': {
    id: 'exclusion-freeform',
    label: 'Exclusion (Poly)',
    category: 'safety',
    icon: 'exclusion-freeform',
    shortcut: 'P',
    description: '3D Exclusion Zone freeform polygon boundary',
    propertyGroups: ['exclusion-freeform-note', 'exclusion-altitude']
  },
  'boundary-polygon': {
    id: 'boundary-polygon',
    label: 'Boundary / Parcel',
    category: 'drawing',
    icon: 'boundary-polygon',
    shortcut: 'B',
    description: 'Drawing layer for property parcel perimeters and survey boundary envelopes',
    propertyGroups: ['boundary-properties']
  },
  'fiducial-markers': {
    id: 'fiducial-markers',
    label: 'Fiducial / GCPs',
    category: 'survey',
    icon: 'fiducial-markers',
    shortcut: 'M',
    description: 'Ground Control Points (GCPs), check points, and optical fiducial markers for photogrammetry',
    propertyGroups: ['fiducial-properties']
  }
};

// Global state variables
