/** Starting categories. Users can rename, recolour, delete or add their own; nothing here is mandatory. */
export const DEFAULT_CATEGORIES = [
  { name: "Physical", color: "#2F9E44", icon: "activity" },
  { name: "Mental", color: "#1C7ED6", icon: "book" },
  { name: "Emotional", color: "#E8590C", icon: "heart" },
  { name: "Spiritual", color: "#7048E8", icon: "sun" },
  { name: "Academic & Professional", color: "#0C8599", icon: "briefcase" },
  { name: "Financial", color: "#B08900", icon: "wallet" },
  { name: "Personal", color: "#C2255C", icon: "star" },
];

/** A small, optional set of suggestions shown during onboarding (never auto-created). */
export const HABIT_SUGGESTIONS: Record<string, { name: string; schedule_type: "daily" | "weekly"; weekly_target?: number }[]> = {
  Physical: [{ name: "Exercise", schedule_type: "weekly", weekly_target: 3 }, { name: "Drink enough water", schedule_type: "daily" }, { name: "In bed by 23:00", schedule_type: "daily" }],
  Mental: [{ name: "Read 20 pages", schedule_type: "daily" }, { name: "Focused study session", schedule_type: "weekly", weekly_target: 4 }],
  Emotional: [{ name: "Journal for 5 minutes", schedule_type: "daily" }, { name: "Check in with how I feel", schedule_type: "daily" }],
  Spiritual: [{ name: "Quiet time / prayer / meditation", schedule_type: "daily" }, { name: "Write 3 things I'm grateful for", schedule_type: "daily" }],
  "Academic & Professional": [{ name: "Work on a skill", schedule_type: "weekly", weekly_target: 3 }, { name: "Plan tomorrow", schedule_type: "daily" }],
  Financial: [{ name: "Log today's spending", schedule_type: "daily" }, { name: "Review budget", schedule_type: "weekly", weekly_target: 1 }],
  Personal: [{ name: "Tidy my space", schedule_type: "daily" }, { name: "Do one thing I've been putting off", schedule_type: "weekly", weekly_target: 2 }],
};
