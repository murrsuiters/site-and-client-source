--[[
	CaptureModule: put this ModuleScript in ReplicatedStorage.

	A large ModuleScript (several KB of bytecode) delivered at join, required by
	CaptureClient. The body is ordinary code on purpose; only its size matters.
]]

local CaptureModule = {}

CaptureModule.MARKER = "CAPTURE_MODULE_MARKER"

local function checksum(text)
	local sum = 0
	for i = 1, #text do
		sum = (sum * 31 + string.byte(text, i)) % 2147483647
	end
	return sum
end

local function fibonacci(n)
	local a, b = 0, 1
	for _ = 1, n do
		a, b = b, a + b
	end
	return a
end

local function primes(limit)
	local found = {}
	for candidate = 2, limit do
		local isPrime = true
		for _, p in found do
			if p * p > candidate then
				break
			end
			if candidate % p == 0 then
				isPrime = false
				break
			end
		end
		if isPrime then
			table.insert(found, candidate)
		end
	end
	return found
end

local function formatVector(v)
	return string.format("(%.1f, %.1f, %.1f)", v.X, v.Y, v.Z)
end

local Queue = {}
Queue.__index = Queue

function Queue.new()
	return setmetatable({ first = 1, last = 0, items = {} }, Queue)
end

function Queue:push(value)
	self.last += 1
	self.items[self.last] = value
end

function Queue:pop()
	if self.first > self.last then
		return nil
	end
	local value = self.items[self.first]
	self.items[self.first] = nil
	self.first += 1
	return value
end

function Queue:size()
	return self.last - self.first + 1
end

function CaptureModule.describe()
	local queue = Queue.new()
	for i = 1, 10 do
		queue:push(fibonacci(i))
	end
	local total = 0
	while queue:size() > 0 do
		total += queue:pop()
	end
	local primeList = primes(100)
	return string.format(
		"%s fib=%d primes=%d last=%d checksum=%d vec=%s",
		CaptureModule.MARKER,
		total,
		#primeList,
		primeList[#primeList],
		checksum(CaptureModule.MARKER),
		formatVector(Vector3.new(1.5, 2.5, 3.5))
	)
end

return CaptureModule
