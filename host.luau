-- Redirect Tern agent blocks (`<login shell> -l -c omp`) to `agy-tern`,
-- a Tern Surface Protocol frontend for the Antigravity CLI (`agy acp`).
-- Only the bare `omp` command is rewritten; commands like `omp --resume ...`
-- are left untouched.

local function shell_quote(s: string): string
	return "'" .. string.gsub(s, "'", "'\\''") .. "'"
end

local launcher = tern.plugin.dir .. "/bin/agy-tern"

tern.on("spawn", function(spec)
	local args = spec.args
	if args == nil then
		return nil
	end
	for i = 1, #args - 1 do
		if args[i] == "-c" and args[i + 1] == "omp" then
			args[i + 1] = "sh " .. shell_quote(launcher) .. " --tern-agent"
			return spec
		end
	end
	return nil
end)
