-- tarot.lua: the Oceanside Tarot, for a CC: Tweaked computer.
-- The classic seventy-eight cards, redrawn from life at Oceanside. Wands are
-- Birch, Cups are Coffee, Swords are Ice and Pentacles are Wheat.
--
-- Pick a spread, think of a question, and turn the cards over one by one.
-- The cards ask questions; they do not tell the future. The question is
-- never saved anywhere.
--
-- Space, Enter or a click turns a card. With a printer attached, each card
-- prints on its own page as it is turned; every page uses one paper and one
-- ink. A speaker, if there is one, plays a soft chime.

local W, H = term.getSize()
local color = term.isColor()
local function shade(c, plain) return color and c or (plain or colors.white) end

local BG = colors.black
local TEXT = colors.white
local DIM = shade(colors.lightGray)
local TITLE = shade(colors.yellow)

-- ── The deck ───────────────────────────────────────────────────────────────

-- { number, Oceanside name, classic name, upright, reversed }
local MAJORS = {
  { "0", "The Great Voyage", "The Fool",
    "Set out, with nothing packed if need be. What would you go and look for?",
    "One foot is on the shore. What are you still waiting to measure?" },
  { "I", "The Crafting Table", "The Magician",
    "Nine squares, and you already hold what goes in them. What will you make?",
    "The pieces are in the wrong squares, not missing. What could you move?" },
  { "II", "The Library", "The High Priestess",
    "The answer is on a shelf you have walked past. What do you quietly know?",
    "You are reading too loudly to hear. Where could you sit still a while?" },
  { "III", "The Queen Bee", "The Empress",
    "Everything hums because something is cared for. What is growing near you?",
    "You have tended every hive but your own. Who looks after you?" },
  { "IV", "The Farmhouse", "The Emperor",
    "Four walls, a roof and a lit fire. What do people lean on you for?",
    "The door is shut a little too firmly. Which rule could you relax?" },
  { "V", "The Oceanside Way", "The Hierophant",
    "Leave more than you take. Who taught you how things are done?",
    "You know the custom but not the reason. Is it still yours to keep?" },
  { "VI", "The Seat by the Fire", "The Lovers",
    "Somebody has kept you a place. Whom would you choose to sit beside?",
    "Two people are waiting for the other to sit down first. Who goes?" },
  { "VII", "The Boat", "The Chariot",
    "Steer gently and it goes where you look. Where are you looking?",
    "Too much paddle, and you only spin. What could you let drift?" },
  { "VIII", "The Polar Bear", "Strength",
    "Great strength, sitting quietly by the cabin. Where can you be gentle?",
    "Nobody needs you to growl today. What are you guarding so hard?" },
  { "IX", "The Beekeeper", "The Hermit",
    "A season alone with small, steady work. What have you learned from quiet?",
    "The cove is lovely, but the boat is still at the dock. Who misses you?" },
  { "X", "Rock, Paper, Scissors", "Wheel of Fortune",
    "Luck turns, and it is turning. How will you play the next throw?",
    "Tie after tie. Would it hurt so much to lose one and laugh?" },
  { "XI", "The Shared Chest", "Justice",
    "Take what you need and count what you leave. What would be fair?",
    "Somebody's slot is empty. Is there something you owe, or are owed?" },
  { "XII", "The Stuck Door", "The Hanged Man",
    "Stand still. The room looks different from here. What do you notice?",
    "You have been pushing a door that pulls. Whom could you ask for help?" },
  { "XIII", "The Harvest", "Death",
    "Cut, and already replanted. What is finished, so the next can start?",
    "The wheat is ripe and you are still admiring it. What can you let go?" },
  { "XIV", "The Slow Furnace", "Temperance",
    "A little at a time, and nothing burns. What would go better slowly?",
    "Too much fuel, too few potatoes. Where are you out of balance?" },
  { "XV", "The Full Pack", "The Devil",
    "There is no room left to pick up anything good. What are you carrying?",
    "You have started putting things down. Which one felt lightest to lose?" },
  { "XVI", "The Creeper", "The Tower",
    "It all came down at once. What is still standing, and what do you rebuild?",
    "You can hear it hissing. What could you fix before it goes off?" },
  { "XVII", "The Lamp in the Window", "The Star",
    "A small light, left on for whoever is still out. What gives you hope?",
    "The lamp is lit, but you are facing the other way. Where do you look?" },
  { "XVIII", "Moon over the Cove", "The Moon",
    "Everything looks bigger at night. What will it look like in the morning?",
    "The fog is lifting. What was it that you took for a monster?" },
  { "XIX", "Good Morning", "The Sun",
    "Wakey, wakey, rise and shine. What are you plainly glad about?",
    "The sun is up and the curtains are closed. What joy are you putting off?" },
  { "XX", "The Studio Signal", "Judgement",
    "You are being called. There is no road, but is there a river?",
    "You heard the button. What are you pretending not to have heard?" },
  { "XXI", "The Same Shore", "The World",
    "All the way round, and home again. What do you see now that you missed?",
    "One paddle stroke short of the dock. What is left to finish?" },
}

local RANKS = { "Ace", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight",
  "Nine", "Ten", "Page", "Knight", "Queen", "King" }
local MARKS = { "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "Pg", "Kn", "Qu", "Ki" }

-- Each card is { upright, reversed }, Ace to King.
local SUITS = {
  { name = "Birch", classic = "Wands", color = shade(colors.orange),
    about = "Mostly Birch: this is about work, and what warms you to it.",
    art = { "  /\\  ", " /||\\ ", "/_||_\\", "  ||  " },
    cards = {
      { "One sapling, and a whole wood inside it. What are you about to start?",
        "The sapling is still in your pack. What is it waiting for?" },
      { "You can see both fields from the rise. Which way do you want to go?",
        "The map is perfect and nobody has left. What is one small step?" },
      { "You sent something out to sea. What are you hoping comes back?",
        "No ship today. How can you wait well?" },
      { "Lights on the tree and everybody home. What is worth a party?",
        "A quiet party is still a party. Whom would you invite?" },
      { "Everyone is talking at the crafting table at once. What is the game?",
        "The argument is over and nobody noticed. Can you put yours down?" },
      { "You did it, and they saw. Can you enjoy it for a whole minute?",
        "You did it, and nobody saw. Does it still count? It does." },
      { "You have the high ground and good reasons. What is worth standing for?",
        "You are defending a hill nobody wants. What if you came down?" },
      { "Everything is moving at once, like minecarts. What needs you first?",
        "The rails are blocked. What can you do while you wait?" },
      { "Tired, and still standing at the gate. What keeps you there?",
        "You have kept watch long enough. Who could take the next turn?" },
      { "You are carrying every log by yourself. Who has a free hand?",
        "Put half of them down. Did anything bad happen?" },
      { "A letter full of exclamation marks. What are you curious about?",
        "The idea is young and a bit shy. How could you be kind to it?" },
      { "Out of the door before the plan is done. What is worth the hurry?",
        "All that running, in a circle. What would a slow walk show you?" },
      { "Warm, sure, and good company. Who feels braver with you around?",
        "You keep the whole room warm. What keeps you warm?" },
      { "You can already see the finished barn. Who will you build it with?",
        "The barn is grand and the crew is tired. What could be smaller?" },
    } },
  { name = "Coffee", classic = "Cups", color = shade(colors.brown),
    about = "Mostly Coffee: this is about how you feel, and who you feel it with.",
    art = { "  ) ) ", "\\~~~~/", "|    |)", "\\____/" },
    cards = {
      { "A fresh cup, full to the top. What is your heart full of?",
        "The cup has gone cold in your hands. What did you mean to say?" },
      { "Two cups on one table. Who understands you without trying?",
        "Two cups, and a long silence. Which of you could speak first?" },
      { "Friends, and far too many cookies. When did you last laugh hard?",
        "The party is loud and you are tired. Is it all right to go home?" },
      { "A cup is being offered and you have not looked up. What is it?",
        "You have looked up at last. What has been there all along?" },
      { "Three cups spilled, two still standing. What do you still have?",
        "You are mopping up, and humming. What has begun to heal?" },
      { "An old song on the jukebox. Which memory is kind to you?",
        "The old song is ending. What would you like to hear next?" },
      { "Seven recipes and one furnace. Which one do you really want?",
        "The daydreams are clearing. Which one is still there?" },
      { "You leave a good table to look for a better one. What is missing?",
        "Your hand is on the door. Is it time to go, or time to talk?" },
      { "Everything you wished for is in the chest. Have you said thank you?",
        "The chest is full and something is not. What did you really want?" },
      { "Boots by the door, everyone in, soup on. What does home mean to you?",
        "Everyone is in, each in a different room. What would bring them out?" },
      { "A small surprise at the bottom of the cup. What made you smile?",
        "A feeling is tugging at your sleeve. What does it want to show you?" },
      { "Somebody arrives with flowers and no plan. What lovely thing calls you?",
        "Lovely words, and no boat. What would you need to see done?" },
      { "She listens until you have finished. Who needs that from you?",
        "You are holding everybody's cup. Where could you set them down?" },
      { "Calm water over deep water. How do you stay kind in a storm?",
        "The water is flat and something moves below. What is it called?" },
    } },
  { name = "Ice", classic = "Swords", color = shade(colors.lightBlue),
    about = "Mostly Ice: this is about what you think, and what is true.",
    art = { "  /\\  ", " /  \\ ", " \\  / ", "  \\/  " },
    cards = {
      { "Clear ice, and you can see right through. What is simply true?",
        "The window has frosted over. What question would clear it?" },
      { "Two paths over the ice, and your eyes are shut. What if you looked?",
        "You have peeked. What did you already know you would choose?" },
      { "That one hurt. What would you say to a friend who felt this way?",
        "The ice is melting a little. What helps, even slightly?" },
      { "Lie down. The fields will wait for you. When did you last rest?",
        "You have rested, and you are restless. What is the first easy thing?" },
      { "You won the argument and the room went quiet. Was it worth it?",
        "The quarrel has gone stale. Who could say sorry first?" },
      { "Getting into the boat, toward calmer water. What do you leave behind?",
        "You packed the trouble too. What can stay on the shore?" },
      { "Somebody is tiptoeing past the chest. What is not being said?",
        "The secret is tired of hiding. Whom would you trust with it?" },
      { "Walls all around, and no roof. Have you looked up?",
        "There was a door in it all along. Where do you walk first?" },
      { "Awake at tick eighteen thousand, counting worries. Which one is real?",
        "Morning is nearly here. Which worry looks smaller already?" },
      { "It is over, and the sky is getting light. What can you stop doing?",
        "The worst is behind you. Who would be glad to hear it?" },
      { "Bright eyes and a hundred questions. What would you like to find out?",
        "Quick words today. What if you counted to ten first?" },
      { "Straight at it, at full gallop. Is the truth also kind?",
        "You have charged past the turning. Where was it?" },
      { "She sees clearly because she has been through the snow. What do you see?",
        "Clear, and a little cold. What would warm the same words up?" },
      { "A fair mind and a steady voice. What would you tell yourself?",
        "Being right is not the same as being wise. Which is this?" },
    } },
  { name = "Wheat", classic = "Pentacles", color = shade(colors.yellow),
    about = "Mostly Wheat: this is about home, craft, and the things you can hold.",
    art = { " \\|/ ", " \\|/ ", " \\|/ ", "  |  " },
    cards = {
      { "One seed, in good soil. What small thing is worth planting?",
        "The seed went into the wrong bed. Where would it like to be?" },
      { "Two baskets on one shoulder, and still dancing. What are you juggling?",
        "One basket is slipping. Which one may you put down?" },
      { "Three pairs of hands on one wall. Who makes your work better?",
        "Everyone is building a different house. Could you all look at one plan?" },
      { "You have a firm grip on your bread. What would happen if you shared?",
        "Your hands are opening. What is it nice to let go of?" },
      { "Outside in the snow, beside a lit window. Who would open the door?",
        "Somebody saw you out there. Can you let them help?" },
      { "Bread goes both ways across this table. Are you giving, or receiving?",
        "Is this gift tied to a string? Who is holding the other end?" },
      { "You lean on the hoe and watch it grow. Is it doing better than you think?",
        "You keep digging up the seeds to check them. Can you leave them be?" },
      { "The same small job, done well again. What are you getting good at?",
        "Busy hands, and a faraway mind. What would make it yours again?" },
      { "A garden, a full pantry, and nobody to hurry for. Can you enjoy it?",
        "The garden is lovely and there is one chair. Would you like two?" },
      { "Three generations of boots by the door. What will you leave behind?",
        "The house is full and nobody is talking. What story needs telling?" },
      { "A new notebook and sharp pencils. What do you want to learn?",
        "Every page is planned and none is written. What if you began badly?" },
      { "Slow, muddy, and always on time. What are you steady about?",
        "The furrow is so deep you cannot see out. What could change today?" },
      { "Warm kitchen, open door, flour on the sleeves. Whom do you feed?",
        "You fed everyone else first. What would you like for supper?" },
      { "The barn is full, and so is the neighbour's. What is enough?",
        "The barn is full and you are still counting. What are you afraid of?" },
    } },
}

local DECK = {}
for _, m in ipairs(MAJORS) do
  DECK[#DECK + 1] = { mark = m[1], name = m[2], classic = m[3], up = m[4], down = m[5],
    color = shade(colors.purple), art = { " \\ | / ", "-- * --", " / | \\ " } }
end
for s, suit in ipairs(SUITS) do
  for i, c in ipairs(suit.cards) do
    DECK[#DECK + 1] = { mark = MARKS[i], name = RANKS[i] .. " of " .. suit.name,
      classic = RANKS[i] .. " of " .. suit.classic, up = c[1], down = c[2],
      color = suit.color, art = suit.art, suit = s }
  end
end

-- { place, what the place asks about }
local SPREADS = {
  { name = "One card, for the day", places = {
    { "Today", "what to keep in mind" },
  } },
  { name = "Three cards", places = {
    { "Past", "what brought you here" },
    { "Present", "where you are standing" },
    { "Future", "where this is heading, if you like" },
  } },
  { name = "The Bee Cross (ten)", places = {
    { "Heart", "what this is about" },
    { "Crossing", "what gets in the way" },
    { "Roots", "what lies underneath" },
    { "Behind", "what is passing" },
    { "Above", "what you are hoping for" },
    { "Ahead", "what comes next" },
    { "You", "how you see yourself" },
    { "House", "the people around you" },
    { "Hopes", "what you wish for, and what you fear" },
    { "Honey", "what could come of it all" },
  } },
}

-- ── Drawing on the screen ──────────────────────────────────────────────────

local function put(x, y, text, fg, bg)
  if y < 1 or y > H then return end
  term.setCursorPos(x, y)
  term.setTextColor(fg or TEXT)
  term.setBackgroundColor(bg or BG)
  term.write(text)
end

local function clear()
  term.setBackgroundColor(BG)
  term.setTextColor(TEXT)
  term.clear()
end

local function center(y, text, fg)
  put(math.max(1, math.floor((W - #text) / 2) + 1), y, text, fg)
end

-- Break text into lines no wider than w.
local function wrap(text, w)
  local lines, line = {}, ""
  for word in text:gmatch("%S+") do
    while #word > w do
      if line ~= "" then lines[#lines + 1] = line; line = "" end
      lines[#lines + 1] = word:sub(1, w)
      word = word:sub(w + 1)
    end
    if line == "" then line = word
    elseif #line + 1 + #word <= w then line = line .. " " .. word
    else lines[#lines + 1] = line; line = word end
  end
  if line ~= "" then lines[#lines + 1] = line end
  return lines
end

local function paragraph(x, y, w, text, fg)
  for _, l in ipairs(wrap(text, w)) do put(x, y, l, fg); y = y + 1 end
  return y
end

-- A message on the line above the key hints.
local function say(text)
  put(1, H - 1, (" "):rep(W))
  put(2, H - 1, text:sub(1, W - 2), TITLE)
end

local speaker = peripheral.find("speaker")
local function chime(pitch)
  if speaker then pcall(speaker.playNote, "chime", 0.5, pitch) end
end

-- Wait for a letter, a space, Enter or a click. Returns the letter in lower
-- case, or " " for anything that just means "go on", and the row clicked.
local function press()
  while true do
    local ev, a, _, y = os.pullEvent()
    if ev == "char" then return a:lower() end
    if ev == "key" and a == keys.enter then return " " end
    if ev == "mouse_click" or ev == "monitor_touch" then return " ", y end
  end
end

local CARD_W, CARD_H = 15, 11
local WIDE = W >= 40 -- room for the card beside its words

local function cardBox(x, y, bg)
  for i = 0, CARD_H - 1 do
    local edge = i == 0 or i == CARD_H - 1
    put(x, y + i, edge and "+" .. ("-"):rep(CARD_W - 2) .. "+" or "|" .. (" "):rep(CARD_W - 2) .. "|", colors.white, bg)
  end
end

local function drawBack(x, y)
  local bg = shade(colors.blue, colors.black)
  cardBox(x, y, bg)
  for i = 1, CARD_H - 2 do
    put(x + 1, y + i, (i % 2 == 0 and "~ ~ ~ ~ ~ ~ ~" or " ~ ~ ~ ~ ~ ~ "), shade(colors.lightBlue), bg)
  end
end

-- Row i of a card's picture. An upside-down card shows it upside down.
local function artRow(card, i)
  if not card.reversed then return card.art[i] end
  return (card.art[#card.art + 1 - i]:gsub("[/\\]", { ["/"] = "\\", ["\\"] = "/" }))
end

local function drawFace(x, y, card)
  cardBox(x, y, BG)
  local n = #card.art
  local top = y + math.floor((CARD_H - n) / 2)
  for i = 1, n do
    local row = artRow(card, i)
    put(x + math.floor((CARD_W - #row) / 2), top + i - 1, row, card.color)
  end
  put(x + 2, y + 1, card.mark, card.color)
  put(x + CARD_W - 2 - #card.mark, y + CARD_H - 2, card.mark, card.color)
end

-- ── The reading ────────────────────────────────────────────────────────────

local function shuffle(question)
  -- The moment you ask and the words you ask with both stir the deck.
  local seed = os.epoch("utc") % 1000000007
  for i = 1, #question do seed = (seed * 31 + question:byte(i)) % 1000000007 end
  math.randomseed(seed)
  for _ = 1, 10 do math.random() end
  local order = {}
  for i = 1, #DECK do order[i] = i end
  for i = #order, 2, -1 do
    local j = math.random(i)
    order[i], order[j] = order[j], order[i]
  end
  return order
end

local function draw(spread, question)
  local order, hand = shuffle(question), {}
  for i, place in ipairs(spread.places) do
    local c = {}
    for k, v in pairs(DECK[order[i]]) do c[k] = v end
    c.reversed = math.random(2) == 2
    c.place, c.about = place[1], place[2]
    c.says = c.reversed and c.down or c.up
    hand[i] = c
  end
  return hand
end

local function showCard(hand, i, faceUp)
  local card = hand[i]
  clear()
  put(2, 1, card.place, TITLE)
  local count = i .. " of " .. #hand
  put(W - #count, 1, count, DIM)
  local x, y, w = 2, 3, W - 2
  if WIDE then
    if faceUp then drawFace(2, 3, card) else drawBack(2, 3) end
    x, w = CARD_W + 4, W - CARD_W - 4
  end
  y = paragraph(x, y, w, "This place asks about " .. card.about .. ".", DIM) + 1
  if faceUp then
    y = paragraph(x, y, w, card.name, card.color)
    y = paragraph(x, y, w, "(" .. card.classic .. (card.reversed and ", reversed)" or ")"), DIM) + 1
    paragraph(x, y, w, card.says)
  end
  put(2, H, faceUp and (i < #hand and "Space: the next card" or "Space: the whole reading") or "Space: turn it over", DIM)
end

-- What the cards have in common.
local function together(hand)
  if #hand < 3 then return "One card is plenty for one day." end
  local majors, reversed, bySuit = 0, 0, {}
  for _, c in ipairs(hand) do
    if c.suit then bySuit[c.suit] = (bySuit[c.suit] or 0) + 1 else majors = majors + 1 end
    if c.reversed then reversed = reversed + 1 end
  end
  if majors * 2 > #hand then return "Many great cards: this is a big question. Take your time with it." end
  for s, n in pairs(bySuit) do
    if n * 2 > #hand or (n >= 4 and #hand == 10) then return SUITS[s].about end
  end
  if reversed == #hand then return "Every card is upside down. Try looking at it from the other side." end
  if reversed == 0 then return "Every card stands upright. You may know this one already." end
  return "A bit of everything, like a good stew. Which card stayed with you?"
end

-- Print one card on its own page, frame and all. Waits when the printer runs
-- out or its tray (six pages) is full. Returns false if printing was called off.
local function printCard(c, say)
  local p = peripheral.find("printer")
  if not p then say("No printer is attached."); return false end
  while not p.newPage() do
    local why = p.getPaperLevel() < 1 and "The printer needs paper."
      or p.getInkLevel() < 1 and "The printer needs ink."
      or "Take the cards from the printer."
    say(why .. " Space: go on  X: stop")
    if press() == "x" then return false end
  end
  say("Printing...")
  p.setPageTitle("Tarot: " .. c.name)
  local pw, ph = p.getPageSize()
  local function at(x, y, text) p.setCursorPos(x, y); p.write(text) end
  local edge = "+" .. ("-"):rep(pw - 2) .. "+"
  at(1, 1, edge); at(1, ph, edge)
  for y = 2, ph - 1 do at(1, y, "|"); at(pw, y, "|") end
  at(3, 2, c.mark); at(pw - 1 - #c.mark, ph - 1, c.mark)
  local y = 3
  local function middle(text)
    if y < ph - 1 then at(math.floor((pw - #text) / 2) + 1, y, text) end
    y = y + 1
  end
  local function words(text) for _, l in ipairs(wrap(text, pw - 4)) do middle(l) end end
  for i = 1, #c.art do middle(artRow(c, i)) end
  y = y + 1
  words(c.name)
  words("(" .. c.classic .. (c.reversed and ", reversed)" or ")"))
  y = y + 1
  middle(c.place)
  words(c.says)
  while not p.endPage() do
    say("Take the cards from the printer. Space: go on  X: stop")
    if press() == "x" then return false end
  end
  say("Printed. It is in the printer.")
  return true
end

-- The whole reading on one screen. Returns "a" for another, or "q".
local function showReading(hand)
  while true do
    clear()
    put(2, 1, "Your reading", TITLE)
    local y = 3
    for _, c in ipairs(hand) do
      put(2, y, c.place, DIM)
      local name = c.name .. (c.reversed and " (rev)" or "")
      if W < 40 and #hand <= 3 then y = y + 1; put(3, y, name:sub(1, W - 3), c.color)
      else put(12, y, name:sub(1, W - 12), c.color) end
      y = y + 1
    end
    paragraph(2, y + 1, W - 2, together(hand))
    put(2, H, W >= 40 and "P: print again   A: another reading   Q: quit" or "P print  A again  Q quit", DIM)
    local k = press()
    if k == "a" or k == "q" then return k end
    if k == "p" then
      for _, c in ipairs(hand) do if not printCard(c, say) then break end end
    end
  end
end

local function menu()
  clear()
  center(2, "THE OCEANSIDE TAROT", TITLE)
  center(3, "The cards ask. You answer.", DIM)
  for i, s in ipairs(SPREADS) do put(3, 4 + i * 2, i .. "  " .. s.name) end
  put(3, 12, "Q  Quit", DIM)
  while true do
    local k, row = press()
    if k == "q" or row == 12 then return nil end
    local pick = tonumber(k) or (row and (row - 4) / 2)
    if pick and SPREADS[pick] then return SPREADS[pick] end
  end
end

local function ask()
  clear()
  local y = paragraph(2, 2, W - 2, "Think of a question. Type it if you like, or just press Enter.", TITLE)
  y = paragraph(2, y, W - 2, "It is not saved.", DIM)
  put(2, y + 1, "> ")
  term.setCursorBlink(true)
  local q = read()
  term.setCursorBlink(false)
  return q or ""
end

local function shuffling()
  clear()
  for i = 1, 6 do
    center(math.floor(H / 2), "Shuffling" .. ("."):rep(i % 4), DIM)
    chime(6 + i * 2)
    sleep(0.25)
    clear()
  end
end

while true do
  local spread = menu()
  if not spread then break end
  local hand = draw(spread, ask())
  shuffling()
  local printing = peripheral.find("printer") ~= nil
  for i = 1, #hand do
    showCard(hand, i, false)
    press()
    chime(hand[i].reversed and 8 or 15)
    showCard(hand, i, true)
    if printing then printing = printCard(hand[i], say) end
    press()
  end
  if showReading(hand) == "q" then break end
end

clear()
term.setCursorPos(1, 1)
print("Thank you for asking.")
