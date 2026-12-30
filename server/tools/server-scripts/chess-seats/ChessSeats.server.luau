-- GOATED(ECH)'s chess tables (Beach: Model.Chess, handler "Chess Handler (Read me at top)") need two Seat parts in their game folder,
-- "White Seat" and "Black Seat": the handler's first lines hang their Occupant signals on them and stop with an error when they are not
-- there, so the start button ("Sit and Click to Start") and every piece never got a click handler. This place has chairs (Model.Chess.Other)
-- but no seat parts. Each table gets them, invisible, on the chairs' cushions facing the board: White's on the chair nearer the white pieces.
-- Done in the templates (ServerStorage.Maps / ReplicatedStorage.Maps) before a map is cloned, in every copy already in the Workspace (the
-- handler is started again there) and in every copy added later.
--
-- 2026-12-16 (the owner: "a bunch of bugs in the chess game", players floating over the benches):
--   - the seats' tops are level with the bench (they were 0.4 studs above it, and a seated character sits on the seat's top);
--   - the handler's own bugs are fixed in its code before it runs (PATCHES below, each applied only if its text is found as
--     many times as expected): a win ended nothing (5 s later the turn passed on and play went on) and Black's win named
--     White's player; pieces could be moved before the game was started; every start click added another "(1/2)"; standing up
--     with nobody recorded on the seat stopped the handler with an error, and leaving mid-game left the game running; the king
--     could not take three of its diagonal steps along the board's edges;
--   - the tables' labels show only up close (the four tables' texts piled up on each other), and a piece's name label hides
--     itself after 3 s (its "mouse left" may never come, so it stayed on).
local ServerStorage = game:GetService("ServerStorage")
local RS = game:GetService("ReplicatedStorage")
local Workspace = game:GetService("Workspace")

local function isHandler(d) return d:IsA("Script") and d.Name:find("^Chess Handler") ~= nil end

-- Adds the seats to the handler's folder; false when they are there already or the table can't be worked out.
local function addSeats(handler)
	local board = handler.Parent
	if not board or (board:FindFirstChild("White Seat") and board:FindFirstChild("Black Seat")) then return false end
	local tableModel = board.Parent and board.Parent.Parent
	local other = tableModel and tableModel:FindFirstChild("Other")
	local focus = board:FindFirstChild("CameraFocus")
	local whites = board:FindFirstChild("White")
	local pawn = whites and whites:FindFirstChild("Pawn1")
	if not (other and focus and pawn) then return false end
	local chairs = {}
	for _, c in ipairs(other:GetChildren()) do
		if c:IsA("Model") and c.Name == "Chair" then
			-- the cushion: the chair's part with the biggest top
			local cushion, area = nil, 0
			for _, p in ipairs(c:GetDescendants()) do
				if p:IsA("BasePart") and p.Size.X * p.Size.Z > area then cushion, area = p, p.Size.X * p.Size.Z end
			end
			if cushion then table.insert(chairs, cushion) end
		end
	end
	if #chairs < 2 then return false end
	table.sort(chairs, function(a, b) return (a.Position - pawn.Position).Magnitude < (b.Position - pawn.Position).Magnitude end)
	for i, name in ipairs({ "White Seat", "Black Seat" }) do
		local cushion = chairs[i]
		-- (the seat's top level with the cushion's: a seated character sits on the seat's top)
		local at = cushion.Position + Vector3.new(0, cushion.Size.Y / 2 - 0.2, 0)
		local seat = Instance.new("Seat")
		seat.Name = name
		seat.Size = Vector3.new(2, 0.4, 1.8)
		seat.Anchored = true
		seat.CanCollide = true
		seat.Transparency = 1
		seat.TopSurface = Enum.SurfaceType.Smooth
		seat.BottomSurface = Enum.SurfaceType.Smooth
		seat.CFrame = CFrame.new(at, Vector3.new(focus.Position.X, at.Y, focus.Position.Z))
		seat.Parent = board
	end
	return true
end

local PATCHES = {
	{ why = "game-over flag (the game starts stopped)", count = 1,
		old = [=[local player1=nil
]=],
		new = [=[local player1=nil
local gameOver=true
]=] },
	{ why = "startgame clears it", count = 1,
		old = [=[local function startgame()
]=],
		new = [=[local function startgame()
	gameOver=false
	prime=nil
	selectedpiece=nil
]=] },
	{ why = "no moves while stopped", count = 1,
		old = [=[local function interaction(pc, pl)
]=],
		new = [=[local function interaction(pc, pl)
	if gameOver then return end
]=] },
	{ why = "White win: right name, game ends", count = 1,
		old = [=[script.Parent["Manual Start"].BillboardGui.TextLabel.Text=player1.Name.."(White) wins!"]=],
		new = [=[gameOver=true local _won=(player1 and player1.Name or "White").." (White) wins!" task.defer(function() turn=nil prime=nil script.Parent["Manual Start"].BillboardGui.TextLabel.Text=_won end) task.delay(5, function() if gameOver then script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start" end end)]=] },
	{ why = "Black win: right name, game ends", count = 1,
		old = [=[script.Parent["Manual Start"].BillboardGui.TextLabel.Text=player1.Name.."(Black) wins!"]=],
		new = [=[gameOver=true local _won=(player2 and player2.Name or "Black").." (Black) wins!" task.defer(function() turn=nil prime=nil script.Parent["Manual Start"].BillboardGui.TextLabel.Text=_won end) task.delay(5, function() if gameOver then script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start" end end)]=] },
	{ why = "no 5 s pause before the win shows", count = 2,
		old = [=[wait(5)]=],
		new = [=[]=] },
	{ why = "win text not overwritten", count = 2,
		old = [=[							script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start"
]=],
		new = [=[]=] },
	{ why = "start vote text", count = 2,
		old = [=[script.Parent["Manual Start"].BillboardGui.TextLabel.Text=script.Parent["Manual Start"].BillboardGui.TextLabel.Text.." (1/2)"]=],
		new = [=[script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start (1/2)"]=] },
	{ why = "player1 stands up: no error", count = 1,
		old = [=[player1.Character.Humanoid:UnequipTools()]=],
		new = [=[pcall(function() player1.Character.Humanoid:UnequipTools() end)]=] },
	{ why = "player1's camera tool goes safely", count = 1,
		old = [=[game.Debris:AddItem(player1.Backpack["Camera"],0)]=],
		new = [=[pcall(function() local t=player1.Backpack:FindFirstChild("Camera") or (player1.Character and player1.Character:FindFirstChild("Camera")) if t then t:Destroy() end end)]=] },
	{ why = "player1 stands up: the game stops", count = 1,
		old = [=[		player1=nil
		return
]=],
		new = [=[		player1=nil
		wvote=nil bvote=nil turn=nil prime=nil gameOver=true
		script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start"
		return
]=] },
	{ why = "player2 stands up: no error", count = 1,
		old = [=[player2.Character.Humanoid:UnequipTools()]=],
		new = [=[pcall(function() player2.Character.Humanoid:UnequipTools() end)]=] },
	{ why = "player2's camera tool goes safely", count = 1,
		old = [=[game.Debris:AddItem(player2.Backpack["Camera"],0)]=],
		new = [=[pcall(function() local t=player2.Backpack:FindFirstChild("Camera") or (player2.Character and player2.Character:FindFirstChild("Camera")) if t then t:Destroy() end end)]=] },
	{ why = "player2 stands up: the game stops", count = 1,
		old = [=[		player2=nil
		return
]=],
		new = [=[		player2=nil
		wvote=nil bvote=nil turn=nil prime=nil gameOver=true
		script.Parent["Manual Start"].BillboardGui.TextLabel.Text="Sit and Click to Start"
		return
]=] },
	-- Check (2026-12-17: "you can capture the king, breaking the game"): the handler knew nothing of check, so a move could leave its own
	-- king attacked and the next move took it. After the handler lights a piece's squares, those where the move would leave that side's
	-- king attacked (and a square with a king on it) go dark again; after each move the side to move is told "check", and checkmate
	-- or stalemate ends the game. Clicking an enemy piece on a lit square takes it (it had selected that piece instead).
	{ why = "check, checkmate, stalemate; take by clicking the piece", count = 1,
		old = [=[	--End piece handling
end
]=],
		new = [=[	--End piece handling
end
do
	local KIND = function(name) return string.match(name, "^%a+") end
	local function positions()
		local out = { White = {}, Black = {} }
		for name, v in pairs(white) do if v.Row <= 8 then out.White[name] = { v.Row, v.Column } end end
		for name, v in pairs(black) do if v.Row <= 8 then out.Black[name] = { v.Row, v.Column } end end
		return out
	end
	local function at(pos, r, c)
		for color, list in pairs(pos) do for name, rc in pairs(list) do if rc[1] == r and rc[2] == c then return color, name end end end
		return nil
	end
	local function clear(pos, r1, c1, r2, c2)
		local dr = (r2 > r1 and 1) or (r2 < r1 and -1) or 0
		local dc = (c2 > c1 and 1) or (c2 < c1 and -1) or 0
		local r, c = r1 + dr, c1 + dc
		while r ~= r2 or c ~= c2 do
			if at(pos, r, c) then return false end
			r, c = r + dr, c + dc
		end
		return true
	end
	local function attacks(pos, color, name, rc, r, c)
		local kind = KIND(name)
		local dr, dc = r - rc[1], c - rc[2]
		local ar, ac = math.abs(dr), math.abs(dc)
		if ar == 0 and ac == 0 then return false end
		if kind == "Pawn" then return dr == (color == "White" and 1 or -1) and ac == 1 end
		if kind == "Knight" then return (ar == 1 and ac == 2) or (ar == 2 and ac == 1) end
		if kind == "King" then return ar <= 1 and ac <= 1 end
		local straight, diagonal = (ar == 0 or ac == 0), (ar == ac)
		if (kind == "Rook" and straight) or (kind == "Bishop" and diagonal) or (kind == "Queen" and (straight or diagonal)) then
			return clear(pos, rc[1], rc[2], r, c)
		end
		return false
	end
	local function inCheck(pos, color)
		local king = pos[color].King
		if not king then return true end
		local enemy = color == "White" and "Black" or "White"
		for name, rc in pairs(pos[enemy]) do if attacks(pos, enemy, name, rc, king[1], king[2]) then return true end end
		return false
	end
	-- The position after color's piece name goes to r, c (a piece there is taken); nil when it would take a king.
	local function after(pos, color, name, r, c)
		local copy = { White = {}, Black = {} }
		for col, list in pairs(pos) do for n, rc in pairs(list) do copy[col][n] = { rc[1], rc[2] } end end
		local hitColor, hitName = at(copy, r, c)
		if hitColor then
			if hitName == "King" then return nil end
			copy[hitColor][hitName] = nil
		end
		copy[color][name] = { r, c }
		return copy
	end
	local function safe(pos, color, name, r, c)
		local nextPos = after(pos, color, name, r, c)
		return nextPos ~= nil and not inCheck(nextPos, color)
	end
	-- Castling (2026-12-17): the king two squares toward a rook, the rook to the king's other side. Allowed when neither has moved this
	-- game, the squares between are empty, and the king is not in check, doesn't pass an attacked square and doesn't land on one.
	local moved = { White = {}, Black = {} }
	local function canCastle(pos, color, side)
		local home = color == "White" and 1 or 8
		local king = pos[color].King
		if moved[color].King or not king or king[1] ~= home or king[2] ~= 5 then return false end
		local rookName, rookCol = (side == "king" and "Rook2" or "Rook1"), (side == "king" and 8 or 1)
		local rook = pos[color][rookName]
		if moved[color][rookName] or not rook or rook[1] ~= home or rook[2] ~= rookCol then return false end
		for _, c in ipairs(side == "king" and { 6, 7 } or { 2, 3, 4 }) do if at(pos, home, c) then return false end end
		if inCheck(pos, color) then return false end
		for _, c in ipairs(side == "king" and { 6, 7 } or { 4, 3 }) do
			local nextPos = after(pos, color, "King", home, c)
			if not nextPos or inCheck(nextPos, color) then return false end
		end
		return true
	end
	-- Whether color has any move that doesn't leave its king attacked (the handler's moves and castling; no en passant).
	local function anyMove(pos, color)
		if canCastle(pos, color, "king") or canCastle(pos, color, "queen") then return true end
		for name, rc in pairs(pos[color]) do
			local kind = KIND(name)
			local function try(r, c)
				if r < 1 or r > 8 or c < 1 or c > 8 then return false end
				local who = at(pos, r, c)
				if who == color then return false end
				return safe(pos, color, name, r, c)
			end
			if kind == "Pawn" then
				local dir = color == "White" and 1 or -1
				local r = rc[1] + dir
				if r >= 1 and r <= 8 then
					if not at(pos, r, rc[2]) then
						if safe(pos, color, name, r, rc[2]) then return true end
						local start = color == "White" and 2 or 7
						if rc[1] == start and not at(pos, r + dir, rc[2]) and safe(pos, color, name, r + dir, rc[2]) then return true end
					end
					for _, dc in ipairs({ -1, 1 }) do
						local c = rc[2] + dc
						if c >= 1 and c <= 8 then
							local who = at(pos, r, c)
							if who and who ~= color and safe(pos, color, name, r, c) then return true end
						end
					end
				end
			elseif kind == "Knight" or kind == "King" then
				local steps = kind == "Knight" and { {1,2},{2,1},{-1,2},{-2,1},{1,-2},{2,-1},{-1,-2},{-2,-1} }
					or { {1,0},{-1,0},{0,1},{0,-1},{1,1},{1,-1},{-1,1},{-1,-1} }
				for _, s in ipairs(steps) do if try(rc[1] + s[1], rc[2] + s[2]) then return true end end
			else
				local dirs = {}
				if kind == "Rook" or kind == "Queen" then for _, d in ipairs({ {1,0},{-1,0},{0,1},{0,-1} }) do table.insert(dirs, d) end end
				if kind == "Bishop" or kind == "Queen" then for _, d in ipairs({ {1,1},{1,-1},{-1,1},{-1,-1} }) do table.insert(dirs, d) end end
				for _, d in ipairs(dirs) do
					local r, c = rc[1] + d[1], rc[2] + d[2]
					while r >= 1 and r <= 8 and c >= 1 and c <= 8 do
						local who = at(pos, r, c)
						if who == color then break end
						if safe(pos, color, name, r, c) then return true end
						if who then break end
						r, c = r + d[1], c + d[2]
					end
				end
			end
		end
		return false
	end
	local function label(text) script.Parent["Manual Start"].BillboardGui.TextLabel.Text = text end
	local innerStart = startgame
	startgame = function() moved = { White = {}, Black = {} } innerStart() end
	local inner = interaction
	interaction = function(pc, pl)
		-- Clicking an enemy piece that stands on a lit square: the square is meant.
		if not gameOver and not prime and selectedpiece and pc and pc.Parent and (pc.Parent == w or pc.Parent == b) and selectedpiece.Parent ~= pc.Parent then
			local p = (pc.Parent == w and white or black)[pc.Name]
			local row = p and board:FindFirstChild(tostring(p.Row))
			local square = row and row:FindFirstChild(tostring(p.Column))
			if square and square.Material == Enum.Material.Neon then pc = square end
		end
		local before = turn
		local beforePos = (not gameOver and before) and positions() or nil
		inner(pc, pl)
		if gameOver or turn == nil then return end
		local pos = positions()
		if turn == before then
			-- Squares lit for the selected piece: the ones that leave its own king attacked (or would take a king) go dark.
			if prime or not selectedpiece then return end
			local color = selectedpiece.Parent == w and "White" or (selectedpiece.Parent == b and "Black" or nil)
			local mine = color and pos[color][selectedpiece.Name]
			if not mine then return end
			for r = 1, 8 do
				local row = board:FindFirstChild(tostring(r))
				for c = 1, 8 do
					local square = row and row:FindFirstChild(tostring(c))
					if square and square.Material == Enum.Material.Neon and not safe(pos, color, selectedpiece.Name, r, c) then
						square.Material = Enum.Material.Wood
					end
				end
			end
			if selectedpiece.Name == "King" then
				local home = color == "White" and 1 or 8
				for _, side in ipairs({ "king", "queen" }) do
					if canCastle(pos, color, side) then
						local row = board:FindFirstChild(tostring(home))
						local square = row and row:FindFirstChild(tostring(side == "king" and 7 or 3))
						if square then square.Material = Enum.Material.Neon end
					end
				end
			end
			return
		end
		-- A move was made: what moved is remembered (castling), and a king that went two squares takes its rook along.
		if beforePos and (before == "White" or before == "Black") then
			for name, rc in pairs(beforePos[before]) do
				local now = pos[before][name]
				if not now or now[1] ~= rc[1] or now[2] ~= rc[2] then
					moved[before][name] = true
					if name == "King" and now and now[1] == rc[1] and math.abs(now[2] - rc[2]) == 2 then
						local kingside = now[2] > rc[2]
						local rookName, toCol = (kingside and "Rook2" or "Rook1"), (kingside and 6 or 4)
						local list = before == "White" and white or black
						local folder = before == "White" and w or b
						local rook = folder:FindFirstChild(rookName)
						local row = board:FindFirstChild(tostring(now[1]))
						local square = row and row:FindFirstChild(tostring(toCol))
						if list[rookName] and rook and square then
							list[rookName].Row, list[rookName].Column = now[1], toCol
							rook.Position = square.Position + Vector3.new(0, 0.125, 0)
							moved[before][rookName] = true
						end
						pos = positions()
					end
				end
			end
		end
		if prime then return end
		-- A move was made: the side to move is in check, checkmated or stalemated.
		local side = turn
		local check = inCheck(pos, side)
		if anyMove(pos, side) then
			if check then label("It is " .. side .. "'s turn: CHECK!") end
			return
		end
		gameOver = true
		turn = nil
		local winner = side == "White" and "Black" or "White"
		local who = winner == "White" and player1 or player2
		if check then label((who and who.Name or winner) .. " (" .. winner .. ") wins by checkmate!")
		else label("Stalemate: it's a draw!") end
		task.delay(8, function() if gameOver then label("Sit and Click to Start") end end)
	end
end
]=] },
	{ why = "white king down/col+1 edge", count = 1,
		old = [=[if white[pc.Name]["Row"]-1>0 and white[pc.Name]["Column"]-1>0 then
				if white[pc.Name]["Column"]+1<=8 then
					local spot=board[white[pc.Name]["Row"]-1][tostring(white[pc.Name]["Column"]+1)]]=],
		new = [=[if white[pc.Name]["Row"]-1>0 and white[pc.Name]["Column"]+1<=8 then
				if true then
					local spot=board[white[pc.Name]["Row"]-1][tostring(white[pc.Name]["Column"]+1)]]=] },
	{ why = "white king up/col-1 edge", count = 1,
		old = [=[if white[pc.Name]["Column"]+1<=8 then
					local spot=board[tostring(white[pc.Name]["Row"]+1)][tostring(white[pc.Name]["Column"]-1)]]=],
		new = [=[if true then
					local spot=board[tostring(white[pc.Name]["Row"]+1)][tostring(white[pc.Name]["Column"]-1)]]=] },
	{ why = "white king down/col-1 edge", count = 1,
		old = [=[if white[pc.Name]["Column"]+1<=8 then
					local spot=board[white[pc.Name]["Row"]-1][tostring(white[pc.Name]["Column"]-1)]]=],
		new = [=[if true then
					local spot=board[white[pc.Name]["Row"]-1][tostring(white[pc.Name]["Column"]-1)]]=] },
	{ why = "black king down/col+1 edge", count = 1,
		old = [=[if black[pc.Name]["Row"]-1>0 and black[pc.Name]["Column"]-1>0 then
				if black[pc.Name]["Column"]+1<=8 then
					local spot=board[black[pc.Name]["Row"]-1][tostring(black[pc.Name]["Column"]+1)]]=],
		new = [=[if black[pc.Name]["Row"]-1>0 and black[pc.Name]["Column"]+1<=8 then
				if true then
					local spot=board[black[pc.Name]["Row"]-1][tostring(black[pc.Name]["Column"]+1)]]=] },
	{ why = "black king up/col-1 edge", count = 1,
		old = [=[if black[pc.Name]["Column"]+1<=8 then
					local spot=board[tostring(black[pc.Name]["Row"]+1)][tostring(black[pc.Name]["Column"]-1)]]=],
		new = [=[if true then
					local spot=board[tostring(black[pc.Name]["Row"]+1)][tostring(black[pc.Name]["Column"]-1)]]=] },
	{ why = "black king down/col-1 edge", count = 1,
		old = [=[if black[pc.Name]["Column"]+1<=8 then
					local spot=board[black[pc.Name]["Row"]-1][tostring(black[pc.Name]["Column"]-1)]]=],
		new = [=[if true then
					local spot=board[black[pc.Name]["Row"]-1][tostring(black[pc.Name]["Column"]-1)]]=] },
}

-- The handler's code with the fixes in (plain text replacements; one whose text isn't found as many times as expected is left out).
local function patchHandler(handler): boolean
	if handler:GetAttribute("ReggieChessPatched") then return false end
	local ok, source = pcall(function() return handler.Source end)
	if not ok or type(source) ~= "string" or source == "" then return false end
	local applied, skipped = 0, {}
	for _, p in ipairs(PATCHES) do
		local parts, from = {}, 1
		while true do
			local a, b = string.find(source, p.old, from, true)
			if not a then break end
			table.insert(parts, string.sub(source, from, a - 1))
			from = b + 1
		end
		if #parts == p.count then
			table.insert(parts, string.sub(source, from))
			source = table.concat(parts, p.new)
			applied += 1
		else
			table.insert(skipped, p.why)
		end
	end
	if applied == 0 then return false end
	pcall(function() handler.Source = source end)
	handler:SetAttribute("ReggieChessPatched", true)
	if #skipped > 0 then warn("[chess-seats] handler fixes not applied (its code differs): " .. table.concat(skipped, "; ")) end
	return true
end

-- The table's labels: readable up close only, and a piece's name label (shown while the mouse is over the piece) hides itself again.
local function tidyLabels(board: Instance?)
	if not board then return end
	local start = board:FindFirstChild("Manual Start")
	local gui = start and start:FindFirstChildOfClass("BillboardGui")
	if gui then gui.MaxDistance = 30 end
	for _, side in ipairs({ "White", "Black" }) do
		local folder = board:FindFirstChild(side)
		for _, piece in ipairs(folder and folder:GetChildren() or {}) do
			local label = piece:FindFirstChildOfClass("BillboardGui")
			if label and not label:GetAttribute("ReggieTidy") then
				label:SetAttribute("ReggieTidy", true)
				label.MaxDistance = 15
				label.Enabled = false
				label:GetPropertyChangedSignal("Enabled"):Connect(function()
					if label.Enabled then
						task.delay(3, function() label.Enabled = false end)
					end
				end)
			end
		end
	end
end

-- The handler stops at its first error, so a copy that already ran without the seats is started again (a clone takes its place).
local function restart(handler)
	local parent = handler.Parent
	local copy = handler:Clone()
	handler:Destroy()
	copy.Parent = parent
end

local function templates()
	for _, root in ipairs({ ServerStorage:FindFirstChild("Maps"), RS:FindFirstChild("Maps") }) do
		if root then
			for _, d in ipairs(root:GetDescendants()) do
				if isHandler(d) then addSeats(d) patchHandler(d) end
			end
		end
	end
end
templates()

local fixed = 0
local function live(handler)
	local board = handler.Parent
	local seats = addSeats(handler)
	local patched = patchHandler(handler)
	if seats or patched then
		fixed += 1
		restart(handler)
	end
	tidyLabels(board)
end
for _, d in ipairs(Workspace:GetDescendants()) do
	if isHandler(d) then live(d) end
end
Workspace.DescendantAdded:Connect(function(d)
	if isHandler(d) then
		-- (started on the next step: the seats go in first)
		local seats = addSeats(d)
		local patched = patchHandler(d)
		if seats or patched then fixed += 1 end
		tidyLabels(d.Parent)
	end
end)
print("[chess-seats] chess tables get their seats (" .. fixed .. " started again)")
