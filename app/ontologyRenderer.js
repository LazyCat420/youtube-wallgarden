// ============================================================
//  Wallgarden Ontology Canvas Renderer
//  Native HTML5 Canvas Force-Directed Graph Engine
// ============================================================

// Editorial Garden palette — keep in sync with the :root tokens in index.html
const TYPE_COLORS = {
    Topic: "#7FB48B",          /* moss */
    Channel: "#C9A954",        /* dry gold */
    ContentPattern: "#C67B5C", /* terracotta */
    default: "#7E877C"         /* sage-gray */
};

// Fixed-offset type clustering regions (fractions of the canvas cluster space).
const TYPE_CLUSTER_OFFSETS = {
    "Topic":          { x: -0.2, y: -0.15 },   // Upper-left
    "Channel":        { x:  0.25, y: -0.1 },   // Upper-right
    "ContentPattern": { x:  0.0, y:  0.25 },   // Bottom center
};
const TYPE_CLUSTER_SPACING = 600;

const NODE_SPRING_DURATION_MS = 600;
const EDGE_ANIM_DURATION_MS = 400;

function computeNodeActivation(weight) {
    return weight > 0 ? Math.min(weight, 20) / 20 : 0;
}

function computeNodeRadius(weight, degreeCount) {
    const activation = computeNodeActivation(weight);
    return Math.max(5, 6 + (activation * 16) + Math.min(degreeCount, 10) * 0.8);
}

function buildDegreeMap(nodes, edges) {
    const degreeMap = {};
    nodes.forEach(node => { degreeMap[node.id] = 0; });
    edges.forEach(edge => {
        if (degreeMap[edge.source] !== undefined) degreeMap[edge.source]++;
        if (degreeMap[edge.target] !== undefined) degreeMap[edge.target]++;
    });
    return degreeMap;
}

function createPhysicsNode(node, degreeCount, x, y, addedAt) {
    const activation = computeNodeActivation(node.weight);
    return {
        ...node,
        x,
        y,
        vx: 0,
        vy: 0,
        radius: computeNodeRadius(node.weight, degreeCount),
        _degree: degreeCount,
        activation,
        _addedAt: addedAt
    };
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
}

// Layout/colour bucket for a node; untyped nodes share the 'default' bucket.
function nodeTypeKey(node) {
    return node.type || 'default';
}

function initLayout(nodes, edges, width, height) {
    const centerX = width / 2;
    const centerY = height / 2;

    const degreeMap = buildDegreeMap(nodes, edges);

    const presentTypes = {};
    nodes.forEach(node => { presentTypes[nodeTypeKey(node)] = true; });

    const typeKeys = Object.keys(presentTypes);
    const typeAngleMap = {};
    typeKeys.forEach((type, index) => {
        typeAngleMap[type] = (2 * Math.PI * index) / Math.max(typeKeys.length, 1);
    });

    const clusterRadius = Math.min(width, height) * 0.15;
    const jitterAmount = Math.min(width, height) * 0.08;

    return nodes.map(node => {
        const angle = typeAngleMap[nodeTypeKey(node)];
        const groupCenterX = centerX + clusterRadius * Math.cos(angle);
        const groupCenterY = centerY + clusterRadius * Math.sin(angle);
        const degreeCount = degreeMap[node.id] || 0;

        return createPhysicsNode(
            node, degreeCount,
            groupCenterX + (Math.random() - 0.5) * jitterAmount,
            groupCenterY + (Math.random() - 0.5) * jitterAmount,
            node.createdAt || Date.now()
        );
    });
}

function applyNodePairRepulsion(nodeA, nodeB, indexA, indexB, repulsion, alpha) {
    const deltaX = nodeB.x - nodeA.x;
    const deltaY = nodeB.y - nodeA.y;
    let distanceSquared = deltaX * deltaX + deltaY * deltaY;
    let dirX;
    let dirY;
    let distance;
    // Coincident nodes need a deterministic unit direction so repulsion separates them.
    if (distanceSquared < 1e-6) {
        const angle = ((indexA * 2654435761 + indexB * 40503) & 1023) * (2 * Math.PI / 1024);
        dirX = Math.cos(angle);
        dirY = Math.sin(angle);
        distanceSquared = 1;
        distance = 1;
    } else {
        if (distanceSquared < 1) distanceSquared = 1;
        distance = Math.sqrt(distanceSquared);
        dirX = deltaX / distance;
        dirY = deltaY / distance;
    }

    let force = (repulsion / distanceSquared) * alpha;
    force = Math.min(force, 50);
    const forceX = dirX * force;
    const forceY = dirY * force;
    nodeA.vx -= forceX;
    nodeA.vy -= forceY;
    nodeB.vx += forceX;
    nodeB.vy += forceY;

    const minDist = nodeA.radius + nodeB.radius + 15;
    if (distanceSquared < minDist * minDist) {
        const overlap = minDist - distance;
        const pushX = dirX * overlap * 0.4 * alpha;
        const pushY = dirY * overlap * 0.4 * alpha;

        if (!nodeA._dragging) {
            nodeA.vx -= pushX;
            nodeA.vy -= pushY;
        }
        if (!nodeB._dragging) {
            nodeB.vx += pushX;
            nodeB.vy += pushY;
        }
    }
}

function applySpatialGridRepulsion(nodes, repulsion, alpha) {
    const cellSize = 120;
    const maxCellPeers = 32;
    const cells = new Map();
    for (let i = 0; i < nodes.length; i++) {
        const cx = Math.floor(nodes[i].x / cellSize);
        const cy = Math.floor(nodes[i].y / cellSize);
        const key = cx + "," + cy;
        let bucket = cells.get(key);
        if (!bucket) {
            bucket = { cx, cy, indices: [] };
            cells.set(key, bucket);
        }
        bucket.indices.push(i);
    }

    const neighborOffsets = [[1, 0], [-1, 1], [0, 1], [1, 1]];
    cells.forEach(bucket => {
        const list = bucket.indices;
        for (let a = 0; a < list.length; a++) {
            const idxA = list[a];
            const limit = Math.min(list.length, a + 1 + maxCellPeers);
            for (let b = a + 1; b < limit; b++) {
                const idxB = list[b];
                applyNodePairRepulsion(nodes[idxA], nodes[idxB], idxA, idxB, repulsion, alpha);
            }
        }
        for (let n = 0; n < neighborOffsets.length; n++) {
            const adj = cells.get((bucket.cx + neighborOffsets[n][0]) + "," + (bucket.cy + neighborOffsets[n][1]));
            if (!adj) continue;
            const other = adj.indices;
            for (let a = 0; a < list.length; a++) {
                const idxA = list[a];
                const limit = Math.min(other.length, maxCellPeers);
                for (let b = 0; b < limit; b++) {
                    const idxB = other[b];
                    applyNodePairRepulsion(nodes[idxA], nodes[idxB], idxA, idxB, repulsion, alpha);
                }
            }
        }
    });
}

function physicsTick(nodes, edges, nodeMapById, alpha) {
    if (nodes.length === 0) return;

    const nodeCount = nodes.length;
    const edgeCount = edges.length;

    const repulsion = 1500 + nodeCount * 12;
    const idealLength = 70 + Math.min(nodeCount, 200) * 0.4;
    const attraction = 0.02 + Math.min(edgeCount / Math.max(nodeCount, 1), 2) * 0.008;
    const centerGravity = 0.0005;
    const groupGravity = 0.0025;
    const clusterOffsetGravity = 0.0004; // Weak pull toward fixed type regions
    const damping = 0.82;
    const maxVelocity = 15;

    let centerOfMassX = 0;
    let centerOfMassY = 0;
    nodes.forEach(node => { centerOfMassX += node.x; centerOfMassY += node.y; });
    centerOfMassX /= nodeCount;
    centerOfMassY /= nodeCount;

    const typeCentroids = {};
    const typeCounts = {};

    nodes.forEach(node => {
        const nodeType = nodeTypeKey(node);
        if (!typeCentroids[nodeType]) {
            typeCentroids[nodeType] = { x: 0, y: 0 };
            typeCounts[nodeType] = 0;
        }
        typeCentroids[nodeType].x += node.x;
        typeCentroids[nodeType].y += node.y;
        typeCounts[nodeType]++;
    });

    for (const nodeType in typeCentroids) {
        typeCentroids[nodeType].x /= typeCounts[nodeType];
        typeCentroids[nodeType].y /= typeCounts[nodeType];
    }

    // Small graphs use exact pairwise repulsion; large graphs use a spatial
    // grid so local separation still prevents collapse without O(n²) stalls.
    if (nodeCount <= 500) {
        for (let i = 0; i < nodeCount; i++) {
            for (let j = i + 1; j < nodeCount; j++) {
                applyNodePairRepulsion(nodes[i], nodes[j], i, j, repulsion, alpha);
            }
        }
    } else {
        applySpatialGridRepulsion(nodes, repulsion, alpha);
    }

    edges.forEach(edge => {
        const sourceNode = nodeMapById[edge.source];
        const targetNode = nodeMapById[edge.target];
        if (!sourceNode || !targetNode) return;
        const deltaX = targetNode.x - sourceNode.x;
        const deltaY = targetNode.y - sourceNode.y;
        const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY) || 1;
        const edgeWeight = edge.weight || 0.5;
        const springStrength = attraction * edgeWeight * edgeWeight * 4;
        let force = springStrength * (distance - idealLength) * alpha;
        force = Math.max(-40, Math.min(40, force));
        const forceX = (deltaX / distance) * force;
        const forceY = (deltaY / distance) * force;
        sourceNode.vx += forceX;
        sourceNode.vy += forceY;
        targetNode.vx -= forceX;
        targetNode.vy -= forceY;
    });

    // Per-node pulls and integration. Every pull reads only precomputed
    // centroids, so handling each node start to finish is order-independent.
    nodes.forEach(node => {
        if (node._dragging) return;

        // Pull toward the overall centre of mass
        node.vx += (centerOfMassX - node.x) * centerGravity * alpha;
        node.vy += (centerOfMassY - node.y) * centerGravity * alpha;

        // Pull toward the node's type centroid
        const centroid = typeCentroids[nodeTypeKey(node)];
        if (centroid) {
            node.vx += (centroid.x - node.x) * groupGravity * alpha;
            node.vy += (centroid.y - node.y) * groupGravity * alpha;
        }

        // ── Fixed-offset type clustering ──
        // Pulls each node type toward its fixed region so types separate visually.
        const offset = TYPE_CLUSTER_OFFSETS[node.type];
        if (offset) {
            const targetX = centerOfMassX + offset.x * TYPE_CLUSTER_SPACING;
            const targetY = centerOfMassY + offset.y * TYPE_CLUSTER_SPACING;
            node.vx += (targetX - node.x) * clusterOffsetGravity * alpha;
            node.vy += (targetY - node.y) * clusterOffsetGravity * alpha;
        }

        node.vx *= damping;
        node.vy *= damping;
        const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
        if (speed > maxVelocity) {
            node.vx = (node.vx / speed) * maxVelocity;
            node.vy = (node.vy / speed) * maxVelocity;
        }
        node.x += node.vx;
        node.y += node.vy;
    });
}

class OntologyGraphCanvas {
    constructor(container, onNodeSelected) {
        this.container = container;
        this.onNodeSelected = onNodeSelected;
        this.canvas = document.createElement('canvas');
        this.canvas.style.display = 'block';
        this.canvas.style.width = '100%';
        this.canvas.style.height = '100%';
        this.canvas.style.background = '#131714';
        
        // Remove existing children and append canvas
        this.container.innerHTML = '';
        this.container.appendChild(this.canvas);
        
        this.ctx = this.canvas.getContext('2d');
        this.animationFrameId = null;
        this.renderRequested = false;
        
        this.nodes = [];
        this.edges = [];
        this.nodeMapById = {};
        
        this.transform = { scale: 1, offsetX: 0, offsetY: 0 };
        this.alpha = 1.0;
        
        this.hoveredNodeId = null;
        this.selectedNodeId = null;
        
        this.resetDragState();
        
        this.handleResize = this.handleResize.bind(this);
        this.handleMouseDown = this.handleMouseDown.bind(this);
        this.handleMouseMove = this.handleMouseMove.bind(this);
        this.handleMouseUp = this.handleMouseUp.bind(this);
        this.handleWheel = this.handleWheel.bind(this);
        this.render = this.render.bind(this);
        
        this.initEvents();
        this.handleResize();
    }
    
    resetDragState() {
        this.dragState = { dragging: false, nodeId: null, isPan: false, panStartX: 0, panStartY: 0 };
    }

    rebuildNodeMap() {
        this.nodeMapById = {};
        this.nodes.forEach(node => { this.nodeMapById[node.id] = node; });
    }

    // Mouse position relative to the canvas, in screen (pre-transform) pixels.
    pointerPosition(event) {
        const rect = this.canvas.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    initEvents() {
        this.resizeObserver = new ResizeObserver(this.handleResize);
        this.resizeObserver.observe(this.container);
        
        this.canvas.addEventListener('mousedown', this.handleMouseDown);
        this.canvas.addEventListener('mousemove', this.handleMouseMove);
        this.canvas.addEventListener('mouseup', this.handleMouseUp);
        this.canvas.addEventListener('mouseleave', this.handleMouseUp);
        this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    }
    
    destroy() {
        if (this.animationFrameId !== null) cancelAnimationFrame(this.animationFrameId);
        this.animationFrameId = null;
        this.renderRequested = false;
        if (this.resizeObserver) this.resizeObserver.disconnect();
        this.canvas.removeEventListener('mousedown', this.handleMouseDown);
        this.canvas.removeEventListener('mousemove', this.handleMouseMove);
        this.canvas.removeEventListener('mouseup', this.handleMouseUp);
        this.canvas.removeEventListener('mouseleave', this.handleMouseUp);
        this.canvas.removeEventListener('wheel', this.handleWheel);
        this.container.innerHTML = '';
    }
    
    handleResize() {
        this.canvas.width = this.container.clientWidth || 800;
        this.canvas.height = this.container.clientHeight || 600;
        if (this.nodes.length === 0) {
            this.transform = {
                scale: 1,
                offsetX: this.canvas.width / 2,
                offsetY: this.canvas.height / 2
            };
        }
        this.requestRender();
    }
    
    setData(graphNodes, graphEdges) {
        const canvasWidth = this.canvas.width;
        const canvasHeight = this.canvas.height;
        this.hoveredNodeId = null;
        this.resetDragState();
        if (this.selectedNodeId && !graphNodes.some(node => node.id === this.selectedNodeId)) {
            this.selectedNodeId = null;
            if (this.onNodeSelected) this.onNodeSelected(null);
        }

        if (graphNodes.length === 0) {
            // Preserve a valid transform for the empty graph; without this the
            // min/max recenter math produces NaN offsets and the next update
            // never draws.
            this.nodes = [];
            this.edges = [];
            this.nodeMapById = {};
            this.transform = { scale: 1, offsetX: canvasWidth / 2, offsetY: canvasHeight / 2 };
            this.alpha = 0;
            this.requestRender();
            return;
        }

        this.nodes = initLayout(graphNodes, graphEdges, canvasWidth, canvasHeight);
        this.edges = graphEdges.map(edge => ({
            ...edge,
            _addedAt: edge.createdAt || Date.now()
        }));
        
        this.rebuildNodeMap();
        
        // Settle quickly
        const settleTicks = graphNodes.length > 500 ? 50 : 240;
        for (let i = 0; i < settleTicks; i++) {
            const settleAlpha = 1.0 - (i / settleTicks) * 0.8;
            physicsTick(this.nodes, this.edges, this.nodeMapById, settleAlpha);
        }
        
        this.alpha = 0.4; // Cool down
        
        // Recenter
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        this.nodes.forEach(node => {
            minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x);
            minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y);
        });
        const graphWidth = Math.max(maxX - minX, 1) + 120;
        const graphHeight = Math.max(maxY - minY, 1) + 120;
        const scale = Math.min(canvasWidth / graphWidth, canvasHeight / graphHeight, 2.0);
        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        
        this.transform = {
            scale,
            offsetX: canvasWidth / 2 - centerX * scale,
            offsetY: canvasHeight / 2 - centerY * scale,
        };
        
        this.requestRender();
    }
    
    updateData(graphNodes, graphEdges) {
        if (this.nodes.length === 0 && graphNodes.length > 0) {
            this.setData(graphNodes, graphEdges);
            return;
        }
        const incomingById = new Map(graphNodes.map(node => [node.id, node]));
        const incomingIds = new Set(incomingById.keys());
        const existingIds = new Set(this.nodes.map(node => node.id));
        const newNodes = graphNodes.filter(node => !existingIds.has(node.id));
        const degreeMap = buildDegreeMap(graphNodes, graphEdges);
        const defaultCenter = this.screenToWorld(this.canvas.width / 2, this.canvas.height / 2);

        newNodes.forEach(node => {
            let startX = defaultCenter.x + (Math.random() - 0.5) * 40;
            let startY = defaultCenter.y + (Math.random() - 0.5) * 40;
            const connectedEdge = graphEdges.find(edge =>
                (edge.source === node.id && this.nodeMapById[edge.target]) ||
                (edge.target === node.id && this.nodeMapById[edge.source]));
            if (connectedEdge) {
                const neighborId = connectedEdge.source === node.id ? connectedEdge.target : connectedEdge.source;
                const neighborNode = this.nodeMapById[neighborId];
                if (neighborNode) {
                    startX = neighborNode.x + (Math.random() - 0.5) * 60;
                    startY = neighborNode.y + (Math.random() - 0.5) * 60;
                }
            }

            const physicsNode = createPhysicsNode(
                node, degreeMap[node.id] || 0, startX, startY, Date.now());
            this.nodes.push(physicsNode);
            this.nodeMapById[physicsNode.id] = physicsNode;
        });

        // Remove old nodes and clear stale interaction references
        this.nodes = this.nodes.filter(node => incomingIds.has(node.id));
        if (this.selectedNodeId && !incomingIds.has(this.selectedNodeId)) {
            this.selectedNodeId = null;
            if (this.onNodeSelected) this.onNodeSelected(null);
        }
        if (this.hoveredNodeId && !incomingIds.has(this.hoveredNodeId)) {
            this.hoveredNodeId = null;
        }
        if (this.dragState.nodeId && !incomingIds.has(this.dragState.nodeId)) {
            this.resetDragState();
        }

        // Update existing nodes without resetting physics position/velocity
        this.nodes.forEach(physicsNode => {
            const incomingNode = incomingById.get(physicsNode.id);
            if (!incomingNode) return;
            physicsNode.label = incomingNode.label;
            physicsNode.type = incomingNode.type;
            physicsNode.weight = incomingNode.weight;
            physicsNode.hitCount = incomingNode.hitCount;
            physicsNode.lastSeen = incomingNode.lastSeen;
            physicsNode.activation = computeNodeActivation(incomingNode.weight);
            physicsNode._degree = degreeMap[physicsNode.id] || 0;
            physicsNode.radius = computeNodeRadius(physicsNode.weight, physicsNode._degree);
        });

        const previousEdgeAddedAt = new Map(this.edges.map(edge => [edge.id, edge._addedAt]));
        this.edges = graphEdges.map(edge => {
            const previousAddedAt = previousEdgeAddedAt.get(edge.id);
            return {
                ...edge,
                _addedAt: previousAddedAt !== undefined ? previousAddedAt : (edge.createdAt || Date.now())
            };
        });

        this.rebuildNodeMap();

        if (newNodes.length > 0) {
            this.alpha = Math.max(this.alpha, 0.5);
        } else {
            this.alpha = Math.max(this.alpha, 0.1);
        }

        this.requestRender();
    }
    
    screenToWorld(screenX, screenY) {
        return {
            x: (screenX - this.transform.offsetX) / this.transform.scale,
            y: (screenY - this.transform.offsetY) / this.transform.scale
        };
    }
    
    findNodeAt(worldX, worldY) {
        for (let i = this.nodes.length - 1; i >= 0; i--) {
            const node = this.nodes[i];
            const deltaX = worldX - node.x;
            const deltaY = worldY - node.y;
            if (deltaX * deltaX + deltaY * deltaY <= (node.radius + 4) * (node.radius + 4)) return node;
        }
        return null;
    }
    
    handleMouseDown(event) {
        const { x: screenX, y: screenY } = this.pointerPosition(event);
        const { x: worldX, y: worldY } = this.screenToWorld(screenX, screenY);
        
        const node = this.findNodeAt(worldX, worldY);
        if (node) {
            this.dragState = { dragging: true, nodeId: node.id, isPan: false, panStartX: 0, panStartY: 0 };
            node._dragging = true;
            this.selectedNodeId = node.id;
            if (this.onNodeSelected) this.onNodeSelected(node);
            this.alpha = Math.max(this.alpha, 0.15);
            this.canvas.style.cursor = 'grabbing';
        } else {
            this.dragState = {
                dragging: false, nodeId: null, isPan: true,
                panStartX: screenX, panStartY: screenY,
                panOriginOffsetX: this.transform.offsetX, panOriginOffsetY: this.transform.offsetY
            };
            this.selectedNodeId = null;
            if (this.onNodeSelected) this.onNodeSelected(null);
        }
        this.requestRender();
    }
    
    handleMouseMove(event) {
        const { x: screenX, y: screenY } = this.pointerPosition(event);
        const { x: worldX, y: worldY } = this.screenToWorld(screenX, screenY);
        
        if (this.dragState.dragging && this.dragState.nodeId) {
            const node = this.nodeMapById[this.dragState.nodeId];
            if (node) {
                node.x = worldX;
                node.y = worldY;
                node.vx = 0;
                node.vy = 0;
            }
            this.alpha = Math.max(this.alpha, 0.08);
            this.requestRender();
            return;
        }
        
        if (this.dragState.isPan && this.dragState.panOriginOffsetX !== undefined) {
            this.transform.offsetX = this.dragState.panOriginOffsetX + (screenX - this.dragState.panStartX);
            this.transform.offsetY = this.dragState.panOriginOffsetY + (screenY - this.dragState.panStartY);
            this.requestRender();
            return;
        }
        
        const node = this.findNodeAt(worldX, worldY);
        const prevHoveredId = this.hoveredNodeId;
        this.hoveredNodeId = node ? node.id : null;
        if (!this.dragState.dragging && !this.dragState.isPan) {
            this.canvas.style.cursor = node ? 'pointer' : 'default';
        }
        if (this.hoveredNodeId !== prevHoveredId) {
            this.requestRender();
        }
    }
    
    handleMouseUp() {
        if (this.dragState.nodeId) {
            const node = this.nodeMapById[this.dragState.nodeId];
            if (node) node._dragging = false;
        }
        this.resetDragState();
        this.canvas.style.cursor = 'default';
        this.requestRender();
    }
    
    handleWheel(event) {
        event.preventDefault();
        const { x: mouseX, y: mouseY } = this.pointerPosition(event);
        const zoomFactor = event.deltaY < 0 ? 1.1 : 0.9;
        const newScale = Math.max(0.05, Math.min(10, this.transform.scale * zoomFactor));
        this.transform.offsetX = mouseX - ((mouseX - this.transform.offsetX) / this.transform.scale) * newScale;
        this.transform.offsetY = mouseY - ((mouseY - this.transform.offsetY) / this.transform.scale) * newScale;
        this.transform.scale = newScale;
        this.requestRender();
    }

    requestRender() {
        const isVisible = !!(this.container.offsetWidth || this.container.offsetHeight || this.container.getClientRects().length);
        if (!isVisible) return;
        
        if (!this.renderRequested) {
            this.renderRequested = true;
            this.animationFrameId = requestAnimationFrame(this.render);
        }
    }
    
    // Pill-shaped label drawn just below a node of the given drawn radius.
    drawNodeLabel(node, computedRadius, degree, isSelected, isHovered) {
        const labelText = node.label || node.id;
        const fontSize = isSelected ? 11 : Math.max(8, Math.min(10, 8 + degree * 0.25));
        this.ctx.font = isSelected || isHovered ? `bold ${fontSize}px Inter` : `${fontSize}px Inter`;
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';

        const textWidth = this.ctx.measureText(labelText).width;
        const padX = 6, padY = 4;
        const rectWidth = textWidth + padX * 2, rectHeight = fontSize + padY * 2;
        const rectX = node.x - rectWidth / 2, rectY = node.y + computedRadius + 6;
        this.ctx.globalAlpha = isHovered || isSelected ? 1.0 : Math.min(1.0, 0.45 + degree * 0.08);
        drawRoundedRect(this.ctx, rectX, rectY, rectWidth, rectHeight, 4);
        this.ctx.fillStyle = isSelected ? 'rgba(18, 22, 19, 0.95)' : isHovered ? 'rgba(27, 33, 28, 0.92)' : 'rgba(12, 15, 13, 0.78)';
        this.ctx.fill();
        this.ctx.strokeStyle = isSelected ? '#ffffff' : isHovered ? 'rgba(255, 255, 255, 0.5)' : 'rgba(255, 255, 255, 0.08)';
        this.ctx.lineWidth = isSelected ? 1.5 : 1;
        this.ctx.stroke();
        this.ctx.fillStyle = isSelected ? '#ffffff' : isHovered ? '#F1EFE6' : '#A9B2A4';
        this.ctx.fillText(labelText, node.x, rectY + rectHeight / 2);
        this.ctx.globalAlpha = 1.0;
        this.ctx.textBaseline = 'alphabetic';
    }

    isAnimating(addedAt, frameNow, durationMs) {
        if (!addedAt) return false;
        const elapsed = frameNow - addedAt;
        return elapsed >= 0 && elapsed < durationMs;
    }

    drawEdge(edge, frameNow) {
        const sourceNode = this.nodeMapById[edge.source];
        const targetNode = this.nodeMapById[edge.target];
        if (!sourceNode || !targetNode) return;

        const deltaX = targetNode.x - sourceNode.x;
        const deltaY = targetNode.y - sourceNode.y;
        const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
        if (distance < 1) return;

        const rawWeight = typeof edge.weight === "number" ? edge.weight : 0;
        const edgeWeight = Math.max(0.1, Math.min(10, Math.abs(rawWeight))) / 10;
        const edgeRgb = rawWeight < 0 ? "198, 123, 92" : "140, 150, 140";
        const targetRadius = targetNode.radius || 8;
        const sourceRadius = sourceNode.radius || 8;
        const rimTargetX = targetNode.x - (deltaX / distance) * targetRadius;
        const rimTargetY = targetNode.y - (deltaY / distance) * targetRadius;
        const rimSourceX = sourceNode.x + (deltaX / distance) * sourceRadius;
        const rimSourceY = sourceNode.y + (deltaY / distance) * sourceRadius;

        let edgeProgress = 1.0;
        let edgeAlpha = 1.0;
        if (this.isAnimating(edge._addedAt, frameNow, EDGE_ANIM_DURATION_MS)) {
            edgeProgress = (frameNow - edge._addedAt) / EDGE_ANIM_DURATION_MS;
            edgeAlpha = edgeProgress;
        }

        const drawnEndX = rimSourceX + (rimTargetX - rimSourceX) * edgeProgress;
        const drawnEndY = rimSourceY + (rimTargetY - rimSourceY) * edgeProgress;
        const baseOpacity = 0.1 + edgeWeight * 0.5;
        this.ctx.globalAlpha = edgeAlpha;
        this.ctx.beginPath();
        this.ctx.moveTo(rimSourceX, rimSourceY);
        this.ctx.lineTo(drawnEndX, drawnEndY);
        this.ctx.strokeStyle = `rgba(${edgeRgb}, ${baseOpacity})`;
        this.ctx.lineWidth = 0.3 + edgeWeight * 2.5;
        this.ctx.stroke();

        if (edgeProgress > 0.85 && distance > 30) {
            const arrowLength = 4 + edgeWeight * 4;
            const arrowAngle = Math.PI / 7;
            const angle = Math.atan2(deltaY, deltaX);
            this.ctx.beginPath();
            this.ctx.moveTo(drawnEndX, drawnEndY);
            this.ctx.lineTo(drawnEndX - arrowLength * Math.cos(angle - arrowAngle), drawnEndY - arrowLength * Math.sin(angle - arrowAngle));
            this.ctx.lineTo(drawnEndX - arrowLength * Math.cos(angle + arrowAngle), drawnEndY - arrowLength * Math.sin(angle + arrowAngle));
            this.ctx.closePath();
            this.ctx.fillStyle = `rgba(${edgeRgb}, ${baseOpacity * 0.8})`;
            this.ctx.fill();
        }
        this.ctx.globalAlpha = 1.0;
    }

    drawNode(node, frameNow) {
        const nodeColor = TYPE_COLORS[nodeTypeKey(node)] || TYPE_COLORS.default;
        const isHovered = this.hoveredNodeId === node.id;
        const isSelected = this.selectedNodeId === node.id;
        const baseRadius = node.radius || 8;
        const activation = node.activation || 0;
        const degree = node._degree || 0;

        let computedRadius = baseRadius;
        let nodeAlpha = 1.0;
        if (this.isAnimating(node._addedAt, frameNow, NODE_SPRING_DURATION_MS)) {
            const progressRatio = (frameNow - node._addedAt) / NODE_SPRING_DURATION_MS;
            const springValue = 1 - Math.exp(-6 * progressRatio) * Math.cos(8 * progressRatio);
            computedRadius = baseRadius * Math.max(0, springValue);
            nodeAlpha = Math.min(1, progressRatio * 2);
        }
        if (computedRadius < 0.5) return;

        if ((activation > 0.3 || isSelected) && this.transform.scale > 0.3) {
            const glowRadius = computedRadius + 6 + activation * 8;
            this.ctx.beginPath();
            this.ctx.arc(node.x, node.y, glowRadius, 0, Math.PI * 2);
            this.ctx.fillStyle = `rgba(127, 180, 139, ${0.04 + activation * 0.08})`;
            this.ctx.fill();
        }

        this.ctx.globalAlpha = nodeAlpha;
        this.ctx.beginPath();
        this.ctx.arc(node.x, node.y, computedRadius, 0, Math.PI * 2);
        this.ctx.fillStyle = nodeColor;
        this.ctx.fill();

        if (computedRadius > 4) {
            this.ctx.beginPath();
            this.ctx.arc(node.x - computedRadius * 0.2, node.y - computedRadius * 0.2, computedRadius * 0.4, 0, Math.PI * 2);
            this.ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
            this.ctx.fill();
        }
        this.ctx.globalAlpha = 1.0;

        if (activation > 0.5) {
            const pulse = (Math.sin(frameNow / 200) + 1) / 2;
            this.ctx.beginPath();
            this.ctx.arc(node.x, node.y, computedRadius + 3 + pulse * 5, 0, Math.PI * 2);
            this.ctx.strokeStyle = `rgba(255, 255, 255, ${0.3 - pulse * 0.3})`;
            this.ctx.lineWidth = 1.5;
            this.ctx.stroke();
        }

        if (isSelected || isHovered) {
            this.ctx.beginPath();
            this.ctx.arc(node.x, node.y, computedRadius + 2, 0, Math.PI * 2);
            this.ctx.lineWidth = isSelected ? 2.5 : 1.5;
            this.ctx.strokeStyle = isSelected ? '#ffffff' : 'rgba(255,255,255,0.6)';
            this.ctx.stroke();
        }

        const isImportant = degree > 4 || activation > 0.3;
        const isSemiImportant = degree > 1 || activation > 0.05;
        const shouldShowLabel = isSelected || isHovered || (this.transform.scale > 1.2)
            || (this.transform.scale > 0.8 && isSemiImportant)
            || (this.transform.scale > 0.5 && isImportant)
            || (degree > 6 || activation > 0.5);
        if (shouldShowLabel) {
            this.drawNodeLabel(node, computedRadius, degree, isSelected, isHovered);
        }
    }

    render() {
        this.renderRequested = false;

        let needsPhysics = false;
        if (this.alpha > 0.005 && this.nodes.length > 0) {
            physicsTick(this.nodes, this.edges, this.nodeMapById, this.alpha);
            this.alpha *= 0.993;
            needsPhysics = this.alpha > 0.005;
        }

        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.save();
        this.ctx.setTransform(this.transform.scale, 0, 0, this.transform.scale, this.transform.offsetX, this.transform.offsetY);

        if (this.transform.scale > 0.3) {
            const gridSize = 40;
            const startX = -this.transform.offsetX / this.transform.scale - 200;
            const startY = -this.transform.offsetY / this.transform.scale - 200;
            const endX = (this.canvas.width - this.transform.offsetX) / this.transform.scale + 200;
            const endY = (this.canvas.height - this.transform.offsetY) / this.transform.scale + 200;
            this.ctx.fillStyle = 'rgba(126, 135, 124, 0.12)';
            for (let x = Math.floor(startX / gridSize) * gridSize; x < endX; x += gridSize) {
                for (let y = Math.floor(startY / gridSize) * gridSize; y < endY; y += gridSize) {
                    this.ctx.fillRect(x - 0.5, y - 0.5, 1, 1);
                }
            }
        }

        const frameNow = Date.now();
        this.edges.forEach(edge => this.drawEdge(edge, frameNow));
        this.nodes.forEach(node => this.drawNode(node, frameNow));
        this.ctx.restore();

        const hasAnimatingNodes = this.nodes.some(node => this.isAnimating(node._addedAt, frameNow, NODE_SPRING_DURATION_MS));
        const hasAnimatingEdges = this.edges.some(edge => this.isAnimating(edge._addedAt, frameNow, EDGE_ANIM_DURATION_MS));
        const hasPulseNodes = this.nodes.some(node => (node.activation || 0) > 0.5);
        const isInteracting = this.dragState.dragging || this.dragState.isPan;

        if (needsPhysics || hasAnimatingNodes || hasAnimatingEdges || hasPulseNodes || isInteracting) {
            this.requestRender();
        } else {
            this.animationFrameId = null;
        }
    }
}
