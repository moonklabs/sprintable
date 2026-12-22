import type { ImgHTMLAttributes } from 'react';
type P = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src: string | { src: string }; fill?: boolean; priority?: boolean; unoptimized?: boolean; loader?: unknown; quality?: number; placeholder?: string; blurDataURL?: string };
export default function Image({ src, fill: _f, priority: _p, unoptimized: _u, loader: _l, quality: _q, placeholder: _h, blurDataURL: _b, alt, ...rest }: P) { return <img {...rest} alt={alt ?? ''} src={typeof src === 'string' ? src : src.src} />; }
