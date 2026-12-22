// Meals from Pam's HarvestCraft. They reach the bot as nameless items, so each
// is known by its numeric id, through the item registry the server sends at
// login (data/forge-registry.json), and looked up in data/pams-meals.json:
//   registry name → [display name, hunger points, saturation modifier]
// The file lists the foods worth 5 hunger or more; smaller things (butter,
// jelly, cheese) are ingredients and are left alone.
// journal/recipes/sandwiches.md
const fs = require('fs')
const path = require('path')

const MEALS = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'pams-meals.json'), 'utf8'))

// item: anything with { name, type }. registryItems: { id: registry name }.
function mealOf (item, registryItems) {
  if (!item || item.name !== 'unknown') return null
  const row = MEALS[registryItems?.[item.type]]
  if (!row) return null
  const [label, food, modifier] = row
  return { label, food, saturation: Math.round(food * modifier * 20) / 10 }
}

// The most filling meal first.
function sortMeals (items, registryItems) {
  return items
    .map(item => ({ item, meal: mealOf(item, registryItems) }))
    .filter(m => m.meal)
    .sort((a, b) => b.meal.food - a.meal.food)
}

// Whether to take a meal from the shared chest. With plenty there, anyone
// without a meal may. When few are left, a bot that has had one lately leaves
// them for the others.
const PLENTY = 4
const SHARE_MS = 12 * 60 * 60_000
function mayTakeMeal ({ inChest, inPack, lastTakenAt, now = Date.now() }) {
  if (inChest < 1 || inPack > 0) return false
  return inChest >= PLENTY || !lastTakenAt || now - lastTakenAt >= SHARE_MS
}

module.exports = { mealOf, sortMeals, mayTakeMeal }
