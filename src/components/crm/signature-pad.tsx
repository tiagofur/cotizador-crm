'use client';

import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Eraser } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface SignaturePadHandle {
  isEmpty: () => boolean;
  clear: () => void;
  toPngDataUrl: () => string | null;
}

export const SignaturePad = forwardRef<SignaturePadHandle>(function SignaturePad(_, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [hasStroke, setHasStroke] = useState(false);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = getPoint(e);
    ctx.strokeStyle = '#1c1917';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    drawingRef.current = true;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    if (!hasStroke) setHasStroke(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  useImperativeHandle(ref, () => ({
    isEmpty: () => !hasStroke,
    clear,
    toPngDataUrl: () => {
      if (!hasStroke || !canvasRef.current) return null;
      return canvasRef.current.toDataURL('image/png');
    },
  }));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs text-stone-600">
        <span>Firma de conformidad del cliente</span>
        <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={clear}>
          <Eraser className="h-3 w-3" aria-hidden />
          Limpiar
        </Button>
      </div>
      <canvas
        ref={canvasRef}
        width={520}
        height={160}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="w-full h-32 rounded-lg border border-dashed border-stone-300 bg-white touch-none cursor-crosshair"
        aria-label="Área para firma del cliente"
      />
    </div>
  );
});
