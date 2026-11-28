import {useId} from 'react'
import {cn} from '@/lib/utils'

/** 纯蓝扁平分层 R：与桌面图标同源的伴生标记，随界面小尺寸留白缩放。 */
export function BrandMark({className}: {className?: string}) {
  const uid = useId().replace(/:/g, '')
  const loopId = `bm-loop-${uid}`
  const tuckId = `bm-tuck-${uid}`
  const rayId = `bm-ray-${uid}`
  const bowlClipId = `bm-bowl-${uid}`

  return (
    <svg viewBox="0 0 512 512" fill="none" className={cn('size-6 shrink-0', className)} aria-hidden="true">
      <defs>
        <linearGradient id={loopId} x1="320" y1="772" x2="695" y2="270" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0d3794"/>
          <stop offset="45%" stopColor="#165fd6"/>
          <stop offset="100%" stopColor="#1c8ef0"/>
        </linearGradient>
        <linearGradient id={tuckId} x1="408" y1="512" x2="530" y2="512" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#08215c" stopOpacity="0.34"/>
          <stop offset="100%" stopColor="#08215c" stopOpacity="0"/>
        </linearGradient>
        <linearGradient id={rayId} x1="436" y1="478" x2="695" y2="772" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#165dd6"/>
          <stop offset="50%" stopColor="#187ee8"/>
          <stop offset="100%" stopColor="#148be0"/>
        </linearGradient>
        <clipPath id={bowlClipId}>
          <path d="M 408 460 L 562 460 A 52 52 0 0 0 562 356 L 562 252 A 156 156 0 0 1 562 564 L 408 564 Z"/>
        </clipPath>
      </defs>
      <g transform="translate(256 256) scale(0.66) translate(-511 -512)">
        <path
          d="M 304 720 L 304 356 A 104 104 0 0 1 408 252 L 562 252 A 156 156 0 0 1 562 564 L 408 564 L 408 720 A 52 52 0 0 1 304 720 Z M 408 460 L 562 460 A 52 52 0 0 0 562 356 L 428 356 A 20 20 0 0 0 408 376 Z"
          fill={`url(#${loopId})`}
          fillRule="evenodd"
        />
        <g clipPath={`url(#${bowlClipId})`}>
          <rect x="408" y="460" width="124" height="104" fill={`url(#${tuckId})`}/>
        </g>
        <path
          d="M 428.4 543.2 A 52 52 0 1 1 511.6 480.8 L 691.6 720.8 A 32 32 0 0 1 666 772 L 614 772 A 28 28 0 0 1 591.6 760.8 Z"
          fill={`url(#${rayId})`}
        />
      </g>
    </svg>
  )
}
