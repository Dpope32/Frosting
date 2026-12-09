import React, { useState } from 'react'
import { YStack, Text, Input } from 'tamagui'
import { useStockStyles } from './styles'

interface AvgCostInputProps {
  value: string
  onChange: (value: string) => void
  primaryColor: string
  isDark: boolean
}

/** Keeps digits and one decimal point, at most 4 decimals: "12.3456". */
export const sanitizeCostInput = (raw: string): string => {
  const cleaned = raw.replace(/[^0-9.]/g, '')
  const [whole, ...rest] = cleaned.split('.')
  if (rest.length === 0) return whole
  return `${whole}.${rest.join('').slice(0, 4)}`
}

/** Parses the field: a positive number, or undefined when blank or invalid. */
export const parseCostInput = (value: string): number | undefined => {
  if (value.trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** Optional average cost per share, which the asset tracker's PnL column is computed from. */
export function AvgCostInput({ value, onChange, primaryColor, isDark }: AvgCostInputProps) {
  const [focused, setFocused] = useState(false)
  const styles = useStockStyles(primaryColor, focused)
  return (
    <YStack gap="$2">
      <Text fontSize={14} fontWeight="600" color={isDark ? '$color11' : '$color10'} fontFamily="$body">
        Avg Cost per Share (optional)
      </Text>
      <Input
        value={value}
        onChangeText={text => onChange(sanitizeCostInput(text))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="e.g. 142.50"
        placeholderTextColor={(isDark ? 'rgba(255, 255, 255, 0.4)' : 'rgba(0, 0, 0, 0.4)') as any}
        keyboardType="decimal-pad"
        fontFamily="$body"
        {...styles.input}
      />
    </YStack>
  )
}
