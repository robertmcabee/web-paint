import { useEffect, useRef, useState } from 'react'
import { applyPalette, buildPalette, utils } from 'image-q'

const defaultColors = [
  '#000000',
  '#C0C0C0',
  '#808080',
  '#FFFFFF',
  '#800000',
  '#FF0000',
  '#800080',
  '#FF00FF',
  '#008000',
  '#00FF00',
  '#808000',
  '#FFFF00',
  '#000080',
  '#0000FF',
  '#008080',
  '#00FFFF',
]

// Drawing resolution in pixels. CSS controls the canvas size on screen.
const width = 1200
const height = 800
const historyLimit = 10
const tools = ['pencil', 'brush', 'eraser', 'fill', 'eyedropper', 'oval', 'rectangle']
const brushSizes = [1, 3, 8, 16, 30]
const eraserSizes = [4, 8, 12, 20]

function makeBrushTip(size, color) {
  const tip = document.createElement('canvas')
  tip.width = tip.height = size
  const context = tip.getContext('2d')
  context.fillStyle = color
  const radius = Math.max(0.5, size / 2 - 0.25)

  // Build the hard-edged tip once per stroke so fill still sees exact colors.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offsetX = x + 0.5 - size / 2
      const offsetY = y + 0.5 - size / 2
      if (offsetX * offsetX + offsetY * offsetY <= radius * radius) {
        context.fillRect(x, y, 1, 1)
      }
    }
  }

  return tip
}

function toHex([red, green, blue]) {
  return `#${[red, green, blue]
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`
    .toUpperCase()
}

function App() {
  const canvasRef = useRef(null)
  const imageInputRef = useRef(null)
  const imageImportRequestRef = useRef(0)
  const strokeRef = useRef(null)
  const undoHistoryRef = useRef([])
  const redoHistoryRef = useRef([])
  // Store the selected tool, color, and brush size so React can update the controls.
  const [tool, setTool] = useState('pencil')
  const [color, setColor] = useState(defaultColors[0])
  const [imagePaletteColors, setImagePaletteColors] = useState([])
  const [brushSize, setBrushSize] = useState(3)
  const [eraserSize, setEraserSize] = useState(20)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const [debugOpen, setDebugOpen] = useState(false)
  const [hoveredCoords, setHoveredCoords] = useState(null)
  const [imageImportError, setImageImportError] = useState(null)
  const [imageImporting, setImageImporting] = useState(false)
  // Keep the debug panel in sync with the component state.
  const reactState = {
    tool,
    color,
    imagePaletteColors,
    brushSize,
    eraserSize,
    debugOpen,
    hoveredCoords,
    imageImportError,
    imageImporting,
  }

  useEffect(() => {
    const context = canvasRef.current.getContext('2d')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
  }, [])

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (
        event.target instanceof HTMLElement
        && (event.target.isContentEditable || event.target.closest('input, textarea, select'))
      ) return

      if (event.key.toLowerCase() === 'r') {
        const paletteColors = [...defaultColors, ...imagePaletteColors]
        setColor(paletteColors[Math.floor(Math.random() * paletteColors.length)])
        return
      }

      const selectedTool = tools[Number(event.key) - 1]
      if (selectedTool) setTool(selectedTool)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [imagePaletteColors])

  function paint(event, stroke, point) {
    const context = event.currentTarget.getContext('2d')
    const { size } = stroke
    context.fillStyle = stroke.tool === 'eraser' ? '#ffffff' : stroke.color

    const previous = stroke.point ?? point
    const deltaX = point.x - previous.x
    const deltaY = point.y - previous.y
    const steps = Math.ceil(Math.max(Math.abs(deltaX), Math.abs(deltaY)))
    for (let step = 0; step <= steps; step++) {
      const progress = steps === 0 ? 0 : step / steps
      const x = previous.x + deltaX * progress
      const y = previous.y + deltaY * progress
      const left = Math.floor(x - size / 2)
      const top = Math.floor(y - size / 2)
      if (stroke.tip) {
        context.drawImage(stroke.tip, left, top)
      } else {
        context.fillRect(left, top, size, size)
      }
    }

    stroke.point = point
  }

  function drawShape(event, stroke, point) {
    const context = event.currentTarget.getContext('2d')
    context.putImageData(stroke.snapshot, 0, 0)

    const left = Math.min(stroke.start.x, point.x)
    const top = Math.min(stroke.start.y, point.y)
    const right = Math.max(stroke.start.x, point.x)
    const bottom = Math.max(stroke.start.y, point.y)

    const shapeContext = stroke.maskCanvas.getContext('2d')
    shapeContext.clearRect(0, 0, width, height)
    shapeContext.strokeStyle = stroke.color
    shapeContext.lineWidth = 1
    shapeContext.beginPath()
    if (stroke.tool === 'oval') {
      shapeContext.ellipse(
        (left + right) / 2,
        (top + bottom) / 2,
        (right - left) / 2,
        (bottom - top) / 2,
        0,
        0,
        Math.PI * 2,
      )
    } else {
      shapeContext.rect(left, top, right - left, bottom - top)
    }
    shapeContext.stroke()

    const mask = shapeContext.getImageData(0, 0, width, height)
    for (let alpha = 3; alpha < mask.data.length; alpha += 4) {
      mask.data[alpha] = mask.data[alpha] >= 128 ? 255 : 0
    }
    shapeContext.putImageData(mask, 0, 0)
    context.drawImage(stroke.maskCanvas, 0, 0)
  }

  function getPoint(event) {
    const canvas = canvasRef.current
    const bounds = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - bounds.left) * canvas.width / bounds.width,
      y: (event.clientY - bounds.top) * canvas.height / bounds.height,
    }
  }

  function updateHoveredCoords(point) {
    if (!debugOpen) return
    const coords = { x: Math.floor(point.x), y: Math.floor(point.y) }
    setHoveredCoords((current) => (
      current?.x === coords.x && current?.y === coords.y ? current : coords
    ))
  }

  function sampleColor(point) {
    const x = Math.max(0, Math.min(width - 1, Math.floor(point.x)))
    const y = Math.max(0, Math.min(height - 1, Math.floor(point.y)))
    const [red, green, blue] = canvasRef.current.getContext('2d').getImageData(x, y, 1, 1).data
    setColor(toHex([red, green, blue]))
  }

  function saveUndoSnapshot() {
    const context = canvasRef.current.getContext('2d')
    const undoHistory = undoHistoryRef.current
    undoHistory.push(context.getImageData(0, 0, width, height))
    // Drop the oldest snapshot to bound memory use.
    if (undoHistory.length > historyLimit) undoHistory.shift()
    redoHistoryRef.current.length = 0
    setCanUndo(true)
    setCanRedo(false)
  }

  function undoCanvas() {
    const undoHistory = undoHistoryRef.current
    if (strokeRef.current || undoHistory.length === 0) return
    const context = canvasRef.current.getContext('2d')
    redoHistoryRef.current.push(context.getImageData(0, 0, width, height))
    context.putImageData(undoHistory.pop(), 0, 0)
    setCanUndo(undoHistory.length > 0)
    setCanRedo(true)
  }

  function redoCanvas() {
    const redoHistory = redoHistoryRef.current
    if (strokeRef.current || redoHistory.length === 0) return
    const context = canvasRef.current.getContext('2d')
    undoHistoryRef.current.push(context.getImageData(0, 0, width, height))
    context.putImageData(redoHistory.pop(), 0, 0)
    setCanUndo(true)
    setCanRedo(redoHistory.length > 0)
  }

  function importImage(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return

    setImageImportError(null)
    setImageImporting(true)
    // Image decoding and quantization are async; only the newest import may update the canvas.
    const requestId = ++imageImportRequestRef.current
    const imageUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = async () => {
      try {
        if (requestId !== imageImportRequestRef.current) return

        const importedImageCanvas = document.createElement('canvas')
        importedImageCanvas.width = width
        importedImageCanvas.height = height
        const importedImageContext = importedImageCanvas.getContext('2d')
        if (!importedImageContext) throw new Error('Could not prepare the image for import.')

        importedImageContext.fillStyle = '#ffffff'
        importedImageContext.fillRect(0, 0, width, height)
        const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
        const scaledWidth = image.naturalWidth * scale
        const scaledHeight = image.naturalHeight * scale
        importedImageContext.drawImage(
          image,
          (width - scaledWidth) / 2,
          (height - scaledHeight) / 2,
          scaledWidth,
          scaledHeight,
        )
        const imageData = importedImageContext.getImageData(0, 0, width, height)
        const pointContainer = utils.PointContainer.fromImageData(imageData)
        const palette = await buildPalette([pointContainer], { colors: 16 })
        const imageColors = palette.getPointContainer().getPointArray()
          .filter((point) => point.a > 0)
          .map((point) => toHex([point.r, point.g, point.b]))
        const quantizedImage = await applyPalette(pointContainer, palette, {
          imageQuantization: 'floyd-steinberg',
        })

        if (requestId !== imageImportRequestRef.current) return

        const canvasContext = canvasRef.current?.getContext('2d')
        if (!canvasContext) throw new Error('Could not access the canvas to import this image.')

        importedImageContext.putImageData(
          new ImageData(new Uint8ClampedArray(quantizedImage.toUint8Array()), width, height),
          0,
          0,
        )
        saveUndoSnapshot()
        canvasContext.fillStyle = '#ffffff'
        canvasContext.fillRect(0, 0, width, height)
        canvasContext.drawImage(importedImageCanvas, 0, 0)
        setImagePaletteColors(imageColors)
      } catch (error) {
        if (requestId === imageImportRequestRef.current) {
          const message = error instanceof Error ? error.message : String(error)
          setImageImportError(`Could not process this image: ${message}`)
        }
      } finally {
        URL.revokeObjectURL(imageUrl)
        if (requestId === imageImportRequestRef.current) setImageImporting(false)
      }
    }
    image.onerror = () => {
      URL.revokeObjectURL(imageUrl)
      if (requestId === imageImportRequestRef.current) {
        setImageImportError('Could not load this image file.')
        setImageImporting(false)
      }
    }
    image.src = imageUrl
  }

  function exportCanvas() {
    const link = document.createElement('a')
    link.download = 'web-paint.png'
    link.href = canvasRef.current.toDataURL('image/png')
    link.click()
  }

  function clearCanvas() {
    if (strokeRef.current) return

    saveUndoSnapshot()
    const context = canvasRef.current.getContext('2d')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
  }

  function fillBucket(event) {
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    const point = getPoint(event)
    const x = Math.min(width - 1, Math.floor(point.x))
    const y = Math.min(height - 1, Math.floor(point.y))
    const image = context.getImageData(0, 0, width, height)
    const { data } = image
    const startPixel = y * width + x
    const startOffset = startPixel * 4
    const targetRed = data[startOffset]
    const targetGreen = data[startOffset + 1]
    const targetBlue = data[startOffset + 2]
    const fill = [
      Number.parseInt(color.slice(1, 3), 16),
      Number.parseInt(color.slice(3, 5), 16),
      Number.parseInt(color.slice(5, 7), 16),
      255,
    ]

    if (targetRed === fill[0] && targetGreen === fill[1] && targetBlue === fill[2]) return

    saveUndoSnapshot()
    const visited = new Uint8Array(width * height)
    const stack = new Int32Array(width * height)
    let stackSize = 0

    function addPixel(pixel) {
      if (visited[pixel]) return
      // Mark before enqueueing so each canvas pixel enters the stack only once.
      visited[pixel] = 1
      stack[stackSize++] = pixel
    }

    addPixel(startPixel)
    while (stackSize > 0) {
      const pixel = stack[--stackSize]
      const offset = pixel * 4
      const red = data[offset]
      const green = data[offset + 1]
      const blue = data[offset + 2]
      if (red !== targetRed || green !== targetGreen || blue !== targetBlue) continue

      data.set(fill, offset)
      const pixelX = pixel % width
      if (pixelX > 0) addPixel(pixel - 1)
      if (pixelX < width - 1) addPixel(pixel + 1)
      if (pixel >= width) addPixel(pixel - width)
      if (pixel < width * (height - 1)) addPixel(pixel + width)
    }

    context.putImageData(image, 0, 0)
  }

  function startStroke(event) {
    const point = getPoint(event)
    updateHoveredCoords(point)
    if (event.button !== 0 || strokeRef.current) return
    if (tool === 'eyedropper') {
      sampleColor(point)
      return
    }
    if (tool === 'fill') {
      fillBucket(event)
      return
    }
    // Keep tracking the stroke even if we leave the canvas
    event.currentTarget.setPointerCapture(event.pointerId)
    saveUndoSnapshot()
    if (tool === 'oval' || tool === 'rectangle') {
      const context = event.currentTarget.getContext('2d')
      const maskCanvas = document.createElement('canvas')
      maskCanvas.width = width
      maskCanvas.height = height
      const stroke = {
        pointerId: event.pointerId,
        tool,
        color,
        start: point,
        snapshot: context.getImageData(0, 0, width, height),
        maskCanvas,
      }
      strokeRef.current = stroke
      drawShape(event, stroke, point)
      return
    }
    const size = tool === 'eraser' ? eraserSize : tool === 'brush' ? brushSize : 1
    const tip = tool === 'brush' ? makeBrushTip(size, color) : null
    const stroke = { pointerId: event.pointerId, tool, color, size, tip, point: null }
    strokeRef.current = stroke
    paint(event, stroke, point)
  }

  function moveStroke(event) {
    const point = getPoint(event)
    updateHoveredCoords(point)
    // Add a segment only when the pointer that started the stroke moves.
    const stroke = strokeRef.current
    if (stroke?.pointerId === event.pointerId) {
      if (stroke.tool === 'oval' || stroke.tool === 'rectangle') {
        drawShape(event, stroke, point)
      } else {
        paint(event, stroke, point)
      }
    }
  }

  function endStroke(event) {
    // Clear the stroke on release
    if (strokeRef.current?.pointerId === event.pointerId) {
      strokeRef.current = null
    }
  }

  return (
    <main>
      <h1>
        Web Paint
        <button
          type="button"
          className="debug-toggle"
          aria-label="Toggle debug menu"
          aria-expanded={debugOpen}
          aria-controls="debug-menu"
          onClick={() => {
            setHoveredCoords(null)
            setDebugOpen((isOpen) => !isOpen)
          }}
        >
          ?
        </button>
      </h1>
      {debugOpen && (
        <section id="debug-menu" className="debug-menu" aria-label="React state">
          <p>Press <em>R</em> to select a random color.</p>
          <p>Use the number keys to select tools.</p>
          <pre>{JSON.stringify(reactState, null, 2)}</pre>
        </section>
      )}

      <div className="editor">
        <div className="tools">
          <button type="button" className={tool === 'pencil' ? 'selected' : ''} onClick={() => setTool('pencil')}>
            <span className="pencil-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'brush' ? 'selected' : ''} onClick={() => setTool('brush')}>
            <span className="brush-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'eraser' ? 'selected' : ''} onClick={() => setTool('eraser')}>
            <span className="eraser-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'fill' ? 'selected' : ''} onClick={() => setTool('fill')}>
            <span className="fill-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'eyedropper' ? 'selected' : ''} onClick={() => setTool('eyedropper')}>
            <span className="eyedropper-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'oval' ? 'selected' : ''} onClick={() => setTool('oval')}>
            <span className="oval-icon" aria-hidden="true" />
          </button>
          <button type="button" className={tool === 'rectangle' ? 'selected' : ''} onClick={() => setTool('rectangle')}>
            <span className="rectangle-icon" aria-hidden="true" />
          </button>
          {(tool === 'brush' || tool === 'eraser') && (
            <div className="size-options" role="group" aria-label={`${tool} size`}>
              {(tool === 'eraser' ? eraserSizes : brushSizes).map((size) => (
                <button
                  key={size}
                  type="button"
                  className={size === (tool === 'eraser' ? eraserSize : brushSize) ? 'selected' : ''}
                  aria-label={`${size} pixels`}
                  title={`${size} px`}
                  onClick={() => (tool === 'eraser' ? setEraserSize(size) : setBrushSize(size))}
                >
                  <span className={tool} style={{ width: size, height: size }} />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="workspace">
          <canvas
            ref={canvasRef}
            className={tool}
            width={width}
            height={height}
            onPointerDown={startStroke}
            onPointerMove={moveStroke}
            onPointerUp={(event) => {
              moveStroke(event)
              endStroke(event)
            }}
            onPointerCancel={endStroke}
            onLostPointerCapture={endStroke}
            onPointerLeave={() => {
              if (!strokeRef.current) setHoveredCoords(null)
            }}
          />
        </div>
      </div>

      <div className="color-bar">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          aria-label="Choose image to import"
          hidden
          onChange={importImage}
        />
        <label className="color-picker">
          <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
          Color
        </label>
        <div className="palette-groups">
          <div className="palette" role="group" aria-label="Base colors">
            {defaultColors.map((swatch) => (
              <button
                key={swatch}
                type="button"
                style={{ backgroundColor: swatch }}
                aria-label={swatch}
                className={color === swatch ? 'selected' : ''}
                onClick={() => setColor(swatch)}
              />
            ))}
          </div>
          {imagePaletteColors.length > 0 && (
            <div className="palette" role="group" aria-label="Image colors">
              {imagePaletteColors.map((swatch, index) => (
                <button
                  key={`${swatch}-${index}`}
                  type="button"
                  style={{ backgroundColor: swatch }}
                  aria-label={`Image color ${swatch}`}
                  className={color === swatch ? 'selected' : ''}
                  onClick={() => setColor(swatch)}
                />
              ))}
            </div>
          )}
        </div>
        <div className="image-actions">
          <button type="button" className="clear-canvas-button" onClick={clearCanvas}>
            Clear
          </button>
          <div className="history-actions">
            <button
              type="button"
              className="history-button"
              aria-label="Undo"
              title="Undo"
              disabled={!canUndo}
              onClick={undoCanvas}
            >
              <img src="/undo.png" alt="" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="history-button redo-button"
              aria-label="Redo"
              title="Redo"
              disabled={!canRedo}
              onClick={redoCanvas}
            >
              <img src="/undo.png" alt="" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="import-image-button"
            disabled={imageImporting}
            onClick={() => imageInputRef.current?.click()}
          >
            {imageImporting ? 'Processing...' : 'Import'}
          </button>
          <button type="button" className="export-image-button" onClick={exportCanvas}>
            Export
          </button>
        </div>
      </div>
      {imageImportError && <p className="import-image-error" role="alert">{imageImportError}</p>}
    </main>
  )
}

export default App
