'use client'

import * as React from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'

import { cn } from '@/lib/utils'

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 shadow-xs transition-colors outline-none cursor-pointer data-[state=checked]:bg-[#2CA8A0] data-[state=checked]:border-[#2CA8A0] data-[state=unchecked]:bg-[#0B1626] data-[state=unchecked]:border-slate-600 focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07111E] disabled:cursor-not-allowed disabled:opacity-45',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 rounded-full shadow-sm ring-0 transition-transform data-[state=checked]:translate-x-5 data-[state=checked]:bg-[#07111E] data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-slate-300"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
