-- icefall.lua: a falling-block puzzle for a CC: Tweaked computer.
-- Blocks of ice drop into the well; fill a row from wall to wall and it
-- melts away. The well filling to the top ends the game.
--
-- Left/right move, up (or W/X) turns, down drops faster, space drops all
-- the way, P pauses, Q quits. Holding Ctrl+T stops any CC program.
--
-- Colour on an advanced computer, bracket blocks on a plain one, a note on a
-- speaker if one is attached. The best score is kept in icefall.best.

local W, H = term.getSize()
local COLS, ROWS = 10, math.min(20, H - 1) -- the well, in blocks
local BW = 2 -- each block is two characters wide, which looks square
local WELL_X = 2 -- left wall column
local SIDE_X = WELL_X + COLS * BW + 3 -- the panel on the right

local color = term.isColor()
local C = {
  bg = colors.black,
  wall = color and colors.gray or colors.white,
  text = colors.white,
  dim = color and colors.lightGray or colors.white,
  title = color and colors.lightBlue or colors.white,
}
-- the ice pieces' colours
local ICE = color and { colors.cyan, colors.lightBlue, colors.blue, colors.white, colors.purple, colors.lightGray, colors.magenta }
  or { colors.white, colors.white, colors.white, colors.white, colors.white, colors.white, colors.white }

-- the seven four-block shapes, as cells in a 4x4 box
local SHAPES = {
  { { 0, 1 }, { 1, 1 }, { 2, 1 }, { 3, 1 } }, -- long bar
  { { 1, 0 }, { 2, 0 }, { 1, 1 }, { 2, 1 } }, -- square
  { { 0, 1 }, { 1, 1 }, { 2, 1 }, { 1, 0 } }, -- tee
  { { 1, 0 }, { 2, 0 }, { 0, 1 }, { 1, 1 } }, -- step right
  { { 0, 0 }, { 1, 0 }, { 1, 1 }, { 2, 1 } }, -- step left
  { { 0, 0 }, { 0, 1 }, { 1, 1 }, { 2, 1 } }, -- hook left
  { { 2, 0 }, { 0, 1 }, { 1, 1 }, { 2, 1 } }, -- hook right
}

local speaker = peripheral.find and peripheral.find("speaker") or nil
local function beep(note, pitch)
  if speaker then pcall(speaker.playNote, note, 0.6, pitch) end
end

local BEST_FILE = "icefall.best"
local function load_best()
  if not fs.exists(BEST_FILE) then return 0 end
  local f = fs.open(BEST_FILE, "r"); local n = tonumber(f.readAll()) or 0; f.close(); return n
end
local function save_best(n)
  local f = fs.open(BEST_FILE, "w"); f.write(tostring(n)); f.close()
end

-- draw into a hidden window, then show it in one go: no flicker
local screen = window.create(term.current(), 1, 1, W, H, false)

local well, piece, nextKind, score, lines, level, best, state, fallTimer
-- After a piece touches down it can still slide or turn for a moment before
-- it freezes; each move restarts that moment, up to a limit.
local LOCK_DELAY, LOCK_RESETS = 0.5, 15
local lockTimer, resets

local function cells(p)
  local out = {}
  -- a quarter turn spins a shape inside its box: 4x4 for the bar, 3x3 for
  -- the rest; the square never turns
  local size = (p.kind == 1) and 3 or 2
  for i, c in ipairs(SHAPES[p.kind]) do
    local x, y = c[1], c[2]
    if p.kind ~= 2 then
      for _ = 1, p.rot do x, y = size - y, x end
    end
    out[i] = { p.x + x, p.y + y }
  end
  return out
end

local function fits(p)
  for _, c in ipairs(cells(p)) do
    local x, y = c[1], c[2]
    if x < 1 or x > COLS or y > ROWS then return false end
    if y >= 1 and well[y][x] then return false end
  end
  return true
end

local function drop_interval() return math.max(0.08, 0.8 - (level - 1) * 0.07) end

local function spawn()
  lockTimer, resets = nil, 0
  piece = { kind = nextKind, rot = 0, x = math.floor(COLS / 2) - 1, y = 0 }
  nextKind = math.random(#SHAPES)
  if not fits(piece) then
    state = "over"
    if score > best then best = score; save_best(best) end
    beep("bass", 2)
  end
end

local function new_game()
  well = {}
  for y = 1, ROWS do well[y] = {} end
  score, lines, level = 0, 0, 1
  nextKind = math.random(#SHAPES)
  state = "play"
  spawn()
end

local function clear_rows()
  local cleared = 0
  local y = ROWS
  while y >= 1 do
    local full = true
    for x = 1, COLS do if not well[y][x] then full = false; break end end
    if full then
      table.remove(well, y); table.insert(well, 1, {}); cleared = cleared + 1
    else
      y = y - 1
    end
  end
  if cleared > 0 then
    score = score + cleared * cleared * 100 * level
    lines = lines + cleared
    level = math.floor(lines / 10) + 1
    beep(cleared >= 4 and "bell" or "chime", 10 + cleared * 3)
  end
end

local function lock()
  for _, c in ipairs(cells(piece)) do
    if c[2] >= 1 then well[c[2]][c[1]] = ICE[piece.kind] end
  end
  beep("hat", 8)
  clear_rows()
  spawn()
end

local function landed()
  return not fits({ kind = piece.kind, rot = piece.rot, x = piece.x, y = piece.y + 1 })
end

local function moved()
  if lockTimer and resets < LOCK_RESETS then
    resets = resets + 1
    lockTimer = landed() and os.startTimer(LOCK_DELAY) or nil
  end
end

local function try(dx, dy, drot)
  local p = { kind = piece.kind, rot = (piece.rot + (drot or 0)) % 4, x = piece.x + dx, y = piece.y + dy }
  if fits(p) then piece = p; moved(); return true end
  if drot then -- a turn against a wall or block: try nudging it free
    for _, nx in ipairs({ -1, 1, -2, 2 }) do
      p.x = piece.x + dx + nx
      if fits(p) then piece = p; moved(); return true end
    end
  end
  return false
end

-- ── drawing ────────────────────────────────────────────────────────────────
local function block(x, y, c)
  if y < 1 then return end
  screen.setCursorPos(WELL_X + 1 + (x - 1) * BW, y)
  if color then screen.setBackgroundColor(c); screen.write((" "):rep(BW))
  else screen.setBackgroundColor(C.bg); screen.setTextColor(C.text); screen.write("[]") end
end

local function label(y, k, v)
  screen.setBackgroundColor(C.bg)
  screen.setCursorPos(SIDE_X, y); screen.setTextColor(C.dim); screen.write(k)
  if v then screen.setCursorPos(SIDE_X, y + 1); screen.setTextColor(C.text); screen.write(tostring(v)) end
end

local function draw()
  screen.setBackgroundColor(C.bg)
  screen.clear()
  -- the well
  screen.setBackgroundColor(C.wall)
  for y = 1, ROWS do
    screen.setCursorPos(WELL_X, y); screen.write(" ")
    screen.setCursorPos(WELL_X + COLS * BW + 1, y); screen.write(" ")
  end
  screen.setCursorPos(WELL_X, ROWS + 1); screen.write((" "):rep(COLS * BW + 2))
  for y = 1, ROWS do for x = 1, COLS do if well[y][x] then block(x, y, well[y][x]) end end end
  if state ~= "over" then
    -- where the piece would land, as a faint outline
    local ghost = { kind = piece.kind, rot = piece.rot, x = piece.x, y = piece.y }
    while fits({ kind = ghost.kind, rot = ghost.rot, x = ghost.x, y = ghost.y + 1 }) do ghost.y = ghost.y + 1 end
    screen.setBackgroundColor(C.bg); screen.setTextColor(C.wall)
    for _, c in ipairs(cells(ghost)) do
      if c[2] >= 1 then screen.setCursorPos(WELL_X + 1 + (c[1] - 1) * BW, c[2]); screen.write("::") end
    end
    for _, c in ipairs(cells(piece)) do block(c[1], c[2], ICE[piece.kind]) end
  end
  -- the panel
  screen.setBackgroundColor(C.bg)
  screen.setCursorPos(SIDE_X, 1); screen.setTextColor(C.title); screen.write("ICEFALL")
  label(3, "score", score)
  label(6, "rows", lines)
  label(9, "level", level)
  label(12, "best", math.max(best, score))
  label(15, "next")
  local preview = { kind = nextKind, rot = 0, x = 0, y = 0 }
  for _, c in ipairs(cells(preview)) do
    screen.setCursorPos(SIDE_X + c[1] * BW, 16 + c[2])
    if color then screen.setBackgroundColor(ICE[nextKind]); screen.write("  ")
    else screen.setTextColor(C.text); screen.write("[]") end
  end
  screen.setBackgroundColor(C.bg)
  if state == "paused" or state == "over" then
    local msg = state == "paused" and "paused - P" or "game over - space"
    screen.setTextColor(C.text)
    screen.setCursorPos(WELL_X + 1 + math.floor((COLS * BW - #msg) / 2), math.floor(ROWS / 2))
    screen.write(msg)
  end
  screen.setVisible(true); screen.setVisible(false)
end

-- ── the loop ───────────────────────────────────────────────────────────────
math.randomseed(os.epoch and os.epoch("utc") or os.time())
best = load_best()
new_game()
fallTimer = os.startTimer(drop_interval())
draw()

while true do
  local ev, a = os.pullEvent()
  if ev == "timer" and a == fallTimer then
    -- touching down starts the grace moment instead of freezing at once
    if state == "play" and not try(0, 1) and not lockTimer then lockTimer = os.startTimer(LOCK_DELAY) end
    fallTimer = os.startTimer(drop_interval())
  elseif ev == "timer" and a == lockTimer then
    lockTimer = nil
    if state == "play" and landed() then lock() end
  elseif ev == "key" then
    if a == keys.q then break
    elseif a == keys.p then
      if state == "play" then state = "paused" elseif state == "paused" then state = "play" end
    elseif state == "over" then
      if a == keys.space then new_game() end
    elseif state == "play" then
      if a == keys.left or a == keys.a then try(-1, 0)
      elseif a == keys.right or a == keys.d then try(1, 0)
      elseif a == keys.up or a == keys.w then try(0, 0, 1)
      elseif a == keys.x then try(0, 0, 3)
      elseif a == keys.down or a == keys.s then
        if try(0, 1) then score = score + 1 end
      elseif a == keys.space then
        local n = 0
        while try(0, 1) do n = n + 1 end
        score = score + n * 2
        lock()
      end
    end
  end
  draw()
end

if score > best then save_best(score) end
term.setBackgroundColor(colors.black)
term.setTextColor(colors.white)
term.clear()
term.setCursorPos(1, 1)
print("Thanks for playing Icefall.")
