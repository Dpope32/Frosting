import React, { useState, useRef, useMemo } from 'react'
import { Pressable, Platform as RNPlatform, useColorScheme, Text as RNText, Platform } from 'react-native'
import { isWeb, Stack, Text, XStack, YStack } from 'tamagui'
import { Ionicons } from '@expo/vector-icons'
import * as Haptics from 'expo-haptics'
import { TaskCard, WEB_CARD_HEIGHT } from '@/components/home/TaskCard'
import { TaskContextMenu, TaskContextMenuItem } from '@/components/home/TaskContextMenu'
import { Button } from 'tamagui' 
import { Task } from '@/types/task'
import { RecommendationChipHome } from '@/constants'
import { addDevTasks } from '@/services/dev/devTasks'
import { useRecommendationStore, useUserStore, useEditTaskStore, useToastStore } from '@/store'
import { YearCompleteSection } from '@/components/home/YearCompleteSection'
import { format } from 'date-fns'
import { isIpad } from '@/utils'
import { GreetingSection } from '@/components/home/GreetingSection'
import { EasterEgg } from '../shared/EasterEgg'
import { ProjectSection } from '@/components/home/ProjectSection'
import { TaskProgressBar } from '@/components/home/TaskProgressBar'

interface TaskSectionProps {
  todaysTasks: Task[]
  toggleTaskCompletion: (id: string) => void
  deleteTask: (id: string) => void
  onAddTaskPress: () => void
  onTaskListPress: () => void
}

export const TaskSection = React.memo<TaskSectionProps>(({
  todaysTasks,
  toggleTaskCompletion,
  deleteTask,
  onAddTaskPress,
  onTaskListPress
}) => {
  const openRecommendationModal = useRecommendationStore(s => s.openModal)
  const colorScheme = useColorScheme()
  const isDark = colorScheme === 'dark'
  const todayLocalStr = format(new Date(), 'yyyy-MM-dd')
  const username = useUserStore(s => s.preferences.username);
  const [easterEggVisible, setEasterEggVisible] = useState(false);
  const easterEggTimeout = useRef<NodeJS.Timeout | null>(null);
  const backgroundColor = React.useMemo(() => isDark ? "rgba(0, 0, 0, 0.5)" : "rgba(0, 0, 0, 0.1)",[isDark])
  const showToast = useToastStore(s => s.showToast)

  // Web: right-click menu and ctrl/cmd-click multi-select on the task grid.
  const [menu, setMenu] = useState<{ x: number; y: number; task: Task } | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const closeMenu = React.useCallback(() => setMenu(null), [])

  // The grid shows at most WEB_VISIBLE_ROWS rows and scrolls; fade the bottom edge while more is below.
  const gridRef = useRef<HTMLDivElement | null>(null)
  // When each card was first seen; cards that show up after the first render pop in.
  const firstSeenRef = useRef<Map<string, number> | null>(null)
  const POP_MS = 450
  const isFreshCard = (id: string): boolean => {
    if (!firstSeenRef.current) return false
    const now = Date.now()
    const seen = firstSeenRef.current.get(id)
    if (seen === undefined) {
      firstSeenRef.current.set(id, now)
      return true
    }
    return now - seen < POP_MS
  }
  React.useEffect(() => {
    if (!isWeb) return
    if (!firstSeenRef.current) {
      const now = Date.now() - POP_MS
      firstSeenRef.current = new Map(todaysTasks.map(t => [t.id, now]))
    }
    ensurePopInKeyframes()
  }, [todaysTasks])
  const [moreBelow, setMoreBelow] = useState(false)
  const updateMoreBelow = React.useCallback(() => {
    const el = gridRef.current
    if (!el) return
    setMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 4)
  }, [])
  
  const uniqueTasks = useMemo(() => {
    const taskGroups: Record<string, Task[]> = {};
    
    todaysTasks.forEach(task => {
      if (!taskGroups[task.name]) {
        taskGroups[task.name] = [];
      }
      taskGroups[task.name].push(task);
    });
    
    return Object.values(taskGroups).map(tasks => {
      if (tasks.length === 1) return tasks[0];
      
      const completedTask = tasks.find(task => task.completionHistory[todayLocalStr]);
      if (completedTask) return completedTask;
      
      return tasks[0];
    });
  }, [todaysTasks, todayLocalStr]);

  // Drop selections for tasks that are gone (deleted here or by a sync pull).
  React.useEffect(() => {
    setSelectedIds(prev => {
      if (prev.size === 0) return prev
      const live = new Set(uniqueTasks.map(t => t.id))
      const next = new Set([...prev].filter(id => live.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [uniqueTasks])

  React.useEffect(() => {
    if (!isWeb) return
    updateMoreBelow()
    const el = gridRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateMoreBelow)
    observer.observe(el)
    return () => observer.disconnect()
  }, [uniqueTasks.length, updateMoreBelow])

  React.useEffect(() => {
    if (!isWeb || selectedIds.size === 0) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedIds(new Set())
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedIds.size])

  const toggleSelected = React.useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const deleteTasksWithConfirm = React.useCallback((tasks: Task[]) => {
    if (tasks.length === 0) return
    const message = tasks.length === 1
      ? `Delete "${tasks[0].name}"?`
      : `Delete ${tasks.length} tasks?\n\n${tasks.map(t => `• ${t.name}`).join('\n')}`
    if (!window.confirm(message)) return
    tasks.forEach(t => deleteTask(t.id))
    setSelectedIds(new Set())
    showToast(tasks.length === 1 ? 'Task deleted' : `${tasks.length} tasks deleted`, 'success', { position: 'top-right' })
  }, [deleteTask, showToast])

  const menuItems = React.useMemo<TaskContextMenuItem[]>(() => {
    if (!menu) return []
    const { task } = menu
    const selectedTasks = uniqueTasks.filter(t => selectedIds.has(t.id))
    if (selectedIds.has(task.id) && selectedTasks.length > 1) {
      return [
        { key: 'delete-selected', label: `Delete ${selectedTasks.length} selected`, icon: 'trash-outline', destructive: true, onSelect: () => deleteTasksWithConfirm(selectedTasks) },
        { key: 'clear', label: 'Clear selection', icon: 'close-circle-outline', onSelect: () => setSelectedIds(new Set()) },
      ]
    }
    const done = !!task.completionHistory[todayLocalStr]
    return [
      { key: 'toggle', label: done ? 'Mark not done' : 'Mark done', icon: done ? 'arrow-undo-outline' : 'checkmark-circle-outline', onSelect: () => toggleTaskCompletion(task.id) },
      { key: 'edit', label: 'Edit', icon: 'create-outline', onSelect: () => useEditTaskStore.getState().openModal(task) },
      { key: 'select', label: selectedIds.has(task.id) ? 'Deselect' : 'Select (Ctrl+click)', icon: selectedIds.has(task.id) ? 'remove-circle-outline' : 'add-circle-outline', onSelect: () => toggleSelected(task.id) },
      { key: 'delete', label: 'Delete', icon: 'trash-outline', destructive: true, onSelect: () => deleteTasksWithConfirm([task]) },
    ]
  }, [menu, uniqueTasks, selectedIds, todayLocalStr, toggleTaskCompletion, toggleSelected, deleteTasksWithConfirm])


  const handleToggleTask = React.useCallback((id: string) => {
    toggleTaskCompletion(id);
  }, [toggleTaskCompletion]);

  const handleDeleteTask = React.useCallback((id: string) => {
    deleteTask(id);
  }, [deleteTask]);

  const handleTaskListPress = React.useCallback(() => {
    if (RNPlatform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    }
    onTaskListPress()
  }, [onTaskListPress]);

  const handleEasterEgg = React.useCallback(() => {
    if (!isWeb) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    setEasterEggVisible(false);
    if (easterEggTimeout.current) {
      clearTimeout(easterEggTimeout.current);
      easterEggTimeout.current = null;
    }
    easterEggTimeout.current = setTimeout(() => {
      setEasterEggVisible(true);
    }, 100); 
  }, []);

  React.useEffect(() => {
    return () => {
      if (easterEggTimeout.current) {
        clearTimeout(easterEggTimeout.current);
      }
    };
  }, []);

  const completedTasksCount = React.useMemo(() => {
    return uniqueTasks.filter(task => task.completionHistory[todayLocalStr] || false).length;
  }, [uniqueTasks, todayLocalStr]);

  const recommendationChips = React.useMemo(() => (
    <Stack 
      p="$2"
      px={RNPlatform.OS === 'web' ? "$2" : "$1"}
      mt={RNPlatform.OS === 'web' ? "$3" : 0}
      gap={RNPlatform.OS === 'web' ? "$4" : "$2"}
      br={12}
    >
      <YStack width="100%">
        <XStack
          justifyContent={RNPlatform.OS === 'web' ? "space-between" : "center"}
          gap="$2"
          px="$2"
          flexWrap="wrap"
          width="100%"
          flexDirection="row"
        >
          <RecommendationChipHome category="Cleaning" onPress={() => openRecommendationModal('Cleaning')} isDark={isDark}/>
          <RecommendationChipHome category="Wealth" onPress={() => openRecommendationModal('Wealth')} isDark={isDark}/>
          <RecommendationChipHome category="Gym" onPress={() => openRecommendationModal('Gym')} isDark={isDark}/>
          <RecommendationChipHome category="Self-Care" onPress={() => openRecommendationModal('Self-Care')} isDark={isDark}/>
        </XStack>
      </YStack>
    </Stack>
  ), [openRecommendationModal, isDark]);

  return (
    <Stack br={16} px="$0" py={isIpad() ? "$3" : "$2"} paddingBottom={"$0"} backgroundColor={isIpad() ? "transparent" : Platform.OS === 'android' ? backgroundColor : "transparent"}>
      <XStack
        alignItems="center"
        width="100%" 
        marginBottom="$2" 
        gap={isWeb ? "$2" : "$0"}
        px={RNPlatform.OS === 'web' ? "$3" : "$0"}
        justifyContent={RNPlatform.OS === 'web' ? "flex-start" : isIpad() ? "space-between" : "space-between" }
      >
        <Pressable
          onPress={handleTaskListPress}
          style={({ pressed }) => ({
            opacity: pressed ? 0.7 : 1,
            width: 30,
            height: 30,
            borderRadius: 15,
            justifyContent: 'center',
            alignItems: 'center',
            marginRight: isWeb ? 20 : 0,
            marginLeft: isWeb ? 0 : 2
          })}
        >
          <Ionicons
            name="reorder-three-outline"
            size={isWeb ? 23 : 22}
            color="#dbd0c6"
            style={{
              textShadowColor: 'rgba(219, 208, 198, 0.15)',
              textShadowOffset: { width: 0, height: 0 },
              textShadowRadius: 4,
              marginRight: isIpad() ? -20 : -16
            }}
          />
        </Pressable>
        
        <XStack flex={1} justifyContent={RNPlatform.OS === 'web' ? "flex-start" : "center"}>
          {isIpad() ? (
            <GreetingSection username={username} />
          ) : (
            <RNText
            style={{
              fontFamily: 'System',
              color: colorScheme === 'dark' ? "#f9f9f9" : "#f1f1f1",
              fontSize: RNPlatform.OS === 'web' ? 23 : isIpad() ? 21 : 19,
              fontWeight: isWeb ? "600" : "bold",
              marginRight: RNPlatform.OS === 'web' ? 20 : 10,
              marginLeft: RNPlatform.OS === 'web' ? 20 : isIpad() ? -30 : -24
            }}
            numberOfLines={1}
            ellipsizeMode="tail"
           
          >
            {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
          </RNText>
          )}
          {__DEV__ && RNPlatform.OS !== 'android' && (
            <Button
              size="$2"
              circular
              bg="transparent"
              pressStyle={{ scale: 0.95 }}
              animation="quick"
              elevation={4}
              onPress={() => addDevTasks()} 
              position="absolute" 
              right="$3" 
              top="-10%" 
              y="0%" 
            >
              <Text color="#c3c3c3" fontSize={20} fontWeight="bold">+</Text>
            </Button>
          )}
        </XStack>
        {isWeb && (
          <Pressable
            onPress={onAddTaskPress}
            accessibilityRole="button"
            accessibilityLabel="Add task"
            style={({ pressed }) => ({
              opacity: pressed ? 0.7 : 1,
              width: 30,
              height: 30,
              justifyContent: 'center',
              alignItems: 'center',
              marginLeft: 'auto',
            })}
          >
            <Ionicons
              name="add"
              size={24}
              color="#dbd0c6"
              style={{
                textShadowColor: 'rgba(219, 208, 198, 0.15)',
                textShadowOffset: { width: 0, height: 0 },
                textShadowRadius: 4,
              }}
            />
          </Pressable>
        )}
      </XStack>

      <TaskProgressBar 
        completedTasks={completedTasksCount} 
        totalTasks={uniqueTasks.length} 
      />
      <Stack
        flex={1}
        position="relative"
        justifyContent={RNPlatform.OS === 'web' ? 'flex-start' : isIpad() ? 'flex-start' : 'center'}
        px={RNPlatform.OS === 'web' ? "$3" : "$1"}
        py={RNPlatform.OS === 'web' ? "$2" : "$0"}
      >
        {RNPlatform.OS === 'web' ? (
          uniqueTasks.length === 0 ? (
            recommendationChips
          ) : (
            <>
            <div
              ref={gridRef}
              onScroll={updateMoreBelow}
              style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
              gridAutoRows: WEB_CARD_HEIGHT,
              gap: WEB_GRID_GAP,
              alignItems: 'stretch',
              width: '100%',
              boxSizing: 'border-box',
              maxHeight: WEB_VISIBLE_ROWS * WEB_CARD_HEIGHT + (WEB_VISIBLE_ROWS - 1) * WEB_GRID_GAP + 2 * WEB_GRID_PADDING,
              overflowY: 'auto',
              scrollbarWidth: 'thin',
              scrollbarColor: 'rgba(219, 208, 198, 0.3) transparent',
              scrollbarGutter: 'stable',
              padding: WEB_GRID_PADDING,
              ...(moreBelow ? {
                maskImage: 'linear-gradient(to bottom, black calc(100% - 36px), transparent)',
                WebkitMaskImage: 'linear-gradient(to bottom, black calc(100% - 36px), transparent)',
              } : {}),
            }}>
              {uniqueTasks.map((task: Task) => {
                const isCompleted = task.completionHistory[todayLocalStr] || false;
                const isSelected = selectedIds.has(task.id);
                // Ctrl/Cmd-click selects instead of reaching the card (so it never toggles the checkbox).
                const captureModifierClick = (e: any) => {
                  if (!(e.ctrlKey || e.metaKey)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.type === 'click') toggleSelected(task.id);
                };
                
                return (
                  <div key={task.id} style={{ 
                    marginBottom: 0,
                    width: '100%',
                    height: WEB_CARD_HEIGHT,
                    borderRadius: 12,
                    animation: isFreshCard(task.id) ? `kaiba-pop-in ${POP_MS}ms cubic-bezier(0.2, 1.4, 0.4, 1) backwards` : undefined,
                    outline: isSelected ? '2px solid rgba(219, 208, 198, 0.85)' : 'none',
                    outlineOffset: 1,
                    transition: 'transform 0.2s ease',
                    cursor: 'default'
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ x: e.clientX, y: e.clientY, task });
                  }}
                  onPointerDownCapture={captureModifierClick}
                  onMouseDownCapture={captureModifierClick}
                  onPointerUpCapture={captureModifierClick}
                  onMouseUpCapture={captureModifierClick}
                  onClickCapture={captureModifierClick}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.transform = 'translateY(-2px)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.transform = '';
                  }}>
                    <TaskCard
                      title={task.name}
                      time={task.time}
                      category={task.category}
                      priority={task.priority}
                      status={task.recurrencePattern === 'one-time' ? 'One-time' : task.recurrencePattern.charAt(0).toUpperCase() + task.recurrencePattern.slice(1)}
                      checked={isCompleted}
                      tags={task.tags}
                      onCheck={() => handleToggleTask(task.id)}
                      onDelete={() => handleDeleteTask(task.id)}
                    />
                  </div>
                );
              })}
            </div>
            <TaskContextMenu position={menu} items={menuItems} onClose={closeMenu} />
            </>
          )
        ) : (
          <>
            {uniqueTasks.length === 0 ? (
              recommendationChips
            ) : (
              <>
                <XStack
                  flexWrap="wrap"
                  gap={isIpad() ? "$0.5" : "$0"}
                  px={isIpad() ? "$4" : "$3"}
                  paddingLeft={isIpad() ? "$4" : "$4"}
                  paddingVertical="$1"
                  paddingBottom={isIpad() ? "$3" : "$2"}
                  justifyContent={isIpad() ? "center" : "flex-start"}
                  borderBottomWidth={1}
                  borderColor={isDark ? "rgba(255, 255, 255, 0.15)" : "rgba(255, 255, 255, 0.2)"}
                >
                  {uniqueTasks.map((task: Task) => {
                    const isCompleted = task.completionHistory[todayLocalStr] || false;
                    return (
                      <Stack 
                        key={task.id} 
                        width={isIpad() ? "80%" : "99%"}
                        marginBottom="$2"
                        animation="quick"
                      >
                        <TaskCard
                          title={task.name}
                          time={task.time}
                          category={task.category}
                          priority={task.priority}
                          status={task.recurrencePattern === 'one-time' ? 'One-time' : task.recurrencePattern.charAt(0).toUpperCase() + task.recurrencePattern.slice(1)}
                          checked={isCompleted}
                          tags={task.tags}
                          onCheck={() => handleToggleTask(task.id)}
                          onDelete={() => handleDeleteTask(task.id)}
                        />
                      </Stack>
                    );
                  })}
                </XStack>
              </>
            )}
            {!isWeb && <ProjectSection />}
            {!isWeb ? (
              <>
                <Pressable
                  delayLongPress={1500} 
                  hitSlop={{ top: 20, bottom: 40, left: 40, right: 40 }} 
                  android_disableSound={true}
                  onLongPress={handleEasterEgg}
                  onPressIn={() => {
                  }}
                  onPressOut={() => {
                    if (easterEggTimeout.current) {
                      clearTimeout(easterEggTimeout.current);
                      easterEggTimeout.current = null;
                    }
                  }}
                  style={{ 
                    width: '100%', 
                    paddingTop: 8, 
                    zIndex: 20, 
                    position: 'relative',
                    marginTop: 4, 
                  }}
                >
                  <YearCompleteSection />
                </Pressable>
                <EasterEgg
                  visible={easterEggVisible}
                  onAnimationEnd={() => setEasterEggVisible(false)}
                />
              </>
            ) : <YearCompleteSection />}
          </>
        )}
      </Stack>
    </Stack>
  )
})

TaskSection.displayName = 'TaskSection'

const WEB_VISIBLE_ROWS = 3
const WEB_GRID_GAP = 10
const WEB_GRID_PADDING = 10

/** Adds the pop-in keyframes to the page once (web only). */
function ensurePopInKeyframes() {
  if (typeof document === 'undefined' || document.getElementById('kaiba-pop-in-style')) return
  const style = document.createElement('style')
  style.id = 'kaiba-pop-in-style'
  style.textContent = '@keyframes kaiba-pop-in { 0% { opacity: 0; transform: scale(0.6) translateY(8px); } 60% { opacity: 1; } 100% { opacity: 1; transform: scale(1) translateY(0); } }'
  document.head.appendChild(style)
}
