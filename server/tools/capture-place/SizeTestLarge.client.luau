-- SizeTestLarge: LocalScript in ReplicatedFirst. Compiles to well over 280 bytes.
print("SIZE_TEST_LARGE_MARKER start")

local words = { "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet" }
local total = 0
for index, word in words do
	total += #word * index
end
print("SIZE_TEST_LARGE_MARKER words", total)

local function fibonacci(n)
	local a, b = 0, 1
	for _ = 1, n do
		a, b = b, a + b
	end
	return a
end
print("SIZE_TEST_LARGE_MARKER fib", fibonacci(20))

local squares = {}
for i = 1, 12 do
	squares[i] = i * i
end
print("SIZE_TEST_LARGE_MARKER squares", table.concat(squares, ","))

local text = string.rep("abc", 10)
print("SIZE_TEST_LARGE_MARKER text", #text, string.upper(text:sub(1, 6)))
print("SIZE_TEST_LARGE_MARKER done")
