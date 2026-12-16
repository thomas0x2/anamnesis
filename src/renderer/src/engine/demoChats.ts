/**
 * Sessions made by the demo mode of the presenter branch ("demo") share the data folder but are not the learner's
 * own: they never show in chat lists and are never resumed (their files stay on disk and are harmless).
 * Kept free of imports so Node-side tests can use it.
 */
export const isDemoChatId = (id: unknown): boolean => typeof id === 'string' && /^[cs]_demo_/.test(id)
