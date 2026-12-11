extends CharacterBody2D

@export var move_speed: float = 200.0
@export var is_local_player: bool = false
@export var offline_mode: bool = false # Toggle ON for quick offline tests in Godot editor
@export var dev_mode: bool = false     # Toggle ON to enable O/P hotkeys for testing score

@onready var mesh: MeshInstance2D = $MeshInstance2D
@onready var collision: CollisionShape2D = $CollisionShape2D
@onready var name_label: Label = $NameLabel

var last_js_score: int = 0

var player_id: String = ""
var score: int = 0
var is_frozen: bool = false  # Set from the server snapshot

# Position updates go out at a fixed rate (matching the server's 20 Hz tick), only when something
# changed, plus a 1 s heartbeat. Sending every physics frame (60 Hz) flooded the network log.
const UPDATE_SEND_INTERVAL: float = 0.05
const UPDATE_HEARTBEAT_MS: int = 1000
var _send_timer: float = 0.0
var _last_sent_pos: Vector2 = Vector2.INF
var _last_sent_score: int = -1
var _last_sent_ms: int = 0

func _ready() -> void:
	if is_local_player:
		# Expose window.player to JS runtime automatically (Re-export proof!)
		if OS.has_feature("web"):
			JavaScriptBridge.eval("""
				if (!window.player) {
					window.player = { score: 0, x: 0, y: 0 };
				}
			""")

		# 1. Listen for the signal if the server connection completes after spawning
		if not NetworkManager.player_initialized.is_connected(_on_player_initialized):
			NetworkManager.player_initialized.connect(_on_player_initialized)

		# 2. If NetworkManager ALREADY received the code before spawn, apply it immediately
		if not NetworkManager.my_code.is_empty():
			set_player_code(NetworkManager.my_code)
		elif offline_mode:
			set_player_code(generate_random_2char_code())
		else:
			set_player_code("..")
			
		# Connect to CheatManager signals
		CheatManager.camera_zoom_changed.connect(_on_cheat_zoom_changed)
		CheatManager.esp_toggled.connect(_on_esp_toggled)
		
		# Randomize starting position and initialize HUD score on frame 1
		respawn()
			
		# Initialize the UI score display on frame 1
		set_score(score)
	else:
		# For remote dummy players spawned across the network
		if not player_id.is_empty():
			set_player_code(player_id)
		else:
			name_label.text = ".."

func _on_player_initialized(_id: String, code: String) -> void:
	set_player_code(code)

func set_player_code(code_str: String) -> void:
	player_id = code_str
	if name_label:
		name_label.text = player_id
	if code_str != ".." and not code_str.is_empty():
		_apply_color_from_code(code_str)

func _apply_color_from_code(code_str: String) -> void:
	if not mesh or not mesh.material:
		return

	# Duplicate the ShaderMaterial once per player so colors don't overwrite each other
	if not mesh.material.has_meta("unique_instance"):
		mesh.material = mesh.material.duplicate()
		mesh.material.set_meta("unique_instance", true)

	# Golden-ratio hash spreads 2-char codes evenly across bright Agar.io hues
	var hue := fmod(float(abs(code_str.hash())) * 0.61803398875, 1.0)
	var fill_color := Color.from_hsv(hue, 0.82, 0.95)
	var outline_color := Color.from_hsv(hue, 0.90, 0.65)

	var mat := mesh.material as ShaderMaterial
	if mat:
		mat.set_shader_parameter("circle_color", fill_color)
		mat.set_shader_parameter("border_color", outline_color)

# --- SCORE MANAGEMENT LOGIC ---
func set_score(new_score: int) -> void:
	score = clamp(new_score, 0, 10000)
	last_js_score = score  # Keep track so normal gains aren't overridden
	
	# Dynamically set Z-index based on score (Base layer 10 + score)
	# Ensures bigger players always render ON TOP of smaller players and EXP
	z_index = 10 + clamp(score, 0, 1000)
	
	_update_player_scale()
	
	if is_local_player:
		if OS.has_feature("web"):
			JavaScriptBridge.eval("if (window.player) window.player.score = %d;" % score)
			
		var main_node = get_tree().root.get_node_or_null("Main")
		if main_node and main_node.has_method("update_score_hud"):
			main_node.update_score_hud(score)

func add_score(amount: int, orb_id: int = -1) -> void:
	set_score(score + amount)
	
	# Notify the server when eating an EXP orb (1–5 pts) so server-authoritative mode counts it
	if is_local_player and not offline_mode and NetworkManager.is_server_connected and amount > 0 and amount < 10:
		var payload := {
			"type": "eat_orb",
			"amount": amount
		}
		if orb_id >= 0:
			payload["orb_id"] = orb_id
		NetworkManager.send_data(payload)

func generate_random_2char_code() -> String:
	var letters := "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	var numbers := "0123456789"
	var rand_letter := letters[randi() % letters.length()]
	var rand_number := numbers[randi() % numbers.length()]
	
	if randf() < 0.5:
		return rand_letter + rand_number
	else:
		return rand_number + rand_letter

func _physics_process(_delta: float) -> void:
	if not is_local_player:
		return

	# Redraw ESP canvas lines while active
	if CheatManager.esp_enabled:
		queue_redraw()

	# --- DEVTOOLS CONSOLE EXPLOIT BRIDGE ---
	if OS.has_feature("web"):
		var js_score: int = int(JavaScriptBridge.eval("window.player ? window.player.score : -1"))
		
		if NetworkManager.admin_config.authority == "client":
			# EXPLOIT MODE: Accept student console edits directly
			if js_score >= 0 and js_score != last_js_score:
				print("[DevTools Exploit] Score spoof accepted: ", js_score)
				last_js_score = js_score
				set_score(js_score)
		else:
			# SECURED MODE: Override any local console tampering back to true score
			if js_score != score:
				JavaScriptBridge.eval("if (window.player) window.player.score = %d;" % score)

		# Push live coordinates back to window.player for console inspect
		JavaScriptBridge.eval("if (window.player) { window.player.x = %f; window.player.y = %f; }" % [global_position.x, global_position.y])

	if dev_mode:
		if Input.is_key_pressed(KEY_P):
			add_score(10)
		if Input.is_key_pressed(KEY_O):
			add_score(-10)

	# --- ADMIN FREEZE: stand still and stop sending while the server has us frozen ---
	if not offline_mode and NetworkManager.my_frozen:
		velocity = Vector2.ZERO
		return

# --- LOCAL MOVEMENT & CLIENT-SIDE PREDICTION ---
	var dir := get_local_mouse_position()
	if CheatManager.auto_collect_enabled:
		var nearest_orb := _get_nearest_orb()
		if nearest_orb != null:
			dir = nearest_orb.global_position - global_position
		else:
			dir = Vector2.ZERO

	var effective_speed: float = move_speed * CheatManager.speed_multiplier
	var input_velocity := Vector2.ZERO

	if dir.length() > 10.0:
		input_velocity = dir.normalized() * effective_speed

	var use_prediction: bool = NetworkManager.admin_config.get("prediction", true)

	if use_prediction or offline_mode:
		# Move immediately on client without waiting for server round-trip
		velocity = input_velocity
		move_and_slide()
	else:
		# Prediction OFF: Wait for server echo before moving locally!
		velocity = Vector2.ZERO

	# --- OUT-OF-BOUNDS RESPAWN CHECK (4000x4000 arena centered at 0,0) ---
	if abs(global_position.x) > 2050.0 or abs(global_position.y) > 2050.0:
		print("[Bounds] Out of arena bounds! Respawning...")
		respawn()

	# Transmit current position (or desired destination if prediction is off) at UPDATE_SEND_INTERVAL
	_send_timer += _delta
	if not offline_mode and NetworkManager.is_server_connected and _send_timer >= UPDATE_SEND_INTERVAL:
		_send_timer = 0.0
		var send_pos := global_position
		if not use_prediction:
			# Send actual mouse destination so you actually travel across the map after the lag delay
			send_pos = get_global_mouse_position()

		var now_ms := Time.get_ticks_msec()
		var changed := send_pos.distance_to(_last_sent_pos) > 0.5 or score != _last_sent_score
		if changed or now_ms - _last_sent_ms >= UPDATE_HEARTBEAT_MS:
			_last_sent_pos = send_pos
			_last_sent_score = score
			_last_sent_ms = now_ms
			NetworkManager.send_data({
				"type": "update",
				"x": send_pos.x,
				"y": send_pos.y,
				"score": score
			})

func update_from_server(data: Dictionary) -> void:
	if offline_mode:
		return

	var use_interp: bool = NetworkManager.admin_config.get("interpolation", true)
	var use_pred: bool = NetworkManager.admin_config.get("prediction", true)

	# 1. Remote players always update from server packets
	if not is_local_player:
		if data.has("code") and str(data.code) != player_id:
			set_player_code(str(data.code))

		var target_pos := Vector2(data.x, data.y)
		if use_interp:
			global_position = global_position.lerp(target_pos, 0.3)
		else:
			global_position = target_pos
			
		if data.has("score"):
			set_score(int(data.score))

		is_frozen = data.get("frozen", false) == true
		modulate.a = 0.45 if is_frozen else 1.0
		return

	# 1b. Frozen by the server: pin the local player to the server position
	is_frozen = data.get("frozen", false) == true
	if is_frozen and data.has("x") and data.has("y"):
		global_position = Vector2(data.x, data.y)

	# 2. Local player updates position from server ONLY when Client-Side Prediction is OFF
	if not use_pred and data.has("x") and data.has("y"):
		var server_pos := Vector2(data.x, data.y)
		if use_interp:
			global_position = global_position.lerp(server_pos, 0.3)
		else:
			global_position = server_pos

	# 3. Secured Mode score enforcement ONLY (do not overwrite in 'client' mode!)
	if NetworkManager.admin_config.authority == "server" and data.has("score"):
		set_score(int(data.score))

func _update_player_scale() -> void:
	var growth_factor := 1.0 + sqrt(float(max(score, 0)) / 25.0)
	var target_player_scale := Vector2(growth_factor, growth_factor)
	
	var base_zoom := 1.0
	var zoom_factor := base_zoom / (1.0 + (growth_factor - 1.0) * 0.4)
	
	# If CheatManager camera zoom is modified (< 1.0), override default score zoom
	if CheatManager.custom_zoom_level < 1.0:
		zoom_factor = CheatManager.custom_zoom_level

	var target_camera_zoom := Vector2(zoom_factor, zoom_factor)
	
	var tween := create_tween().set_parallel(true)
	
	# Scales the CharacterBody2D -> automatically grows Mesh, CollisionShape2D, and NameLabel together!
	tween.tween_property(self, "scale", target_player_scale, 0.25).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_OUT)
	
	if has_node("Camera2D"):
		var camera := $Camera2D as Camera2D
		tween.tween_property(camera, "zoom", target_camera_zoom, 0.25).set_trans(Tween.TRANS_SINE).set_ease(Tween.EASE_OUT)

func _on_cheat_zoom_changed(new_zoom: float) -> void:
	if has_node("Camera2D"):
		var camera := $Camera2D as Camera2D
		create_tween().tween_property(camera, "zoom", Vector2(new_zoom, new_zoom), 0.2).set_trans(Tween.TRANS_SINE)

# --- ESP DRAWING & SIGNAL HANDLERS ---
func _on_esp_toggled(_enabled: bool) -> void:
	queue_redraw()

func _draw() -> void:
	if not is_local_player or not CheatManager.esp_enabled:
		return

	var main_node = get_tree().root.get_node_or_null("Main")
	if not main_node:
		return

	# Calculate RGB rainbow cycle based on elapsed milliseconds
	var time_offset := Time.get_ticks_msec() * 0.0005
	var hue := fmod(time_offset, 1.0)
	
	# Create glowing RGB line color (Hue, Saturation 1.0, Value 1.0)
	var line_color := Color.from_hsv(hue, 1.0, 1.0, 0.85)

	for child in main_node.get_children():
		# Detect any other player node (e.g. Player2, dummy nodes, or network clients)
		if (child.is_in_group("players") or child.name.begins_with("Player")) and child != self:
			if child is Node2D:
				var local_target_pos := to_local(child.global_position)
				
				# Animated RGB tracer line from local player center to target
				draw_line(Vector2.ZERO, local_target_pos, line_color, 2.5)

func _unhandled_input(event: InputEvent) -> void:
	if not is_local_player:
		return

	if event is InputEventKey and event.pressed and not event.is_echo():
		if event.keycode == KEY_R:
			respawn()

func respawn() -> void:
	print("[Player] Respawning player...")
	
	# 1. Reset score to baseline
	set_score(0)
	
	# 2. Teleport to a random position within grid bounds (e.g., +/- 1000px)
	var spawn_x := randf_range(-1000.0, 1000.0)
	var spawn_y := randf_range(-1000.0, 1000.0)
	global_position = Vector2(spawn_x, spawn_y)
	
	# 3. Notify server if connected so remote clients see instant position snap
	if not offline_mode and NetworkManager.is_server_connected:
		NetworkManager.send_data({
			"type": "respawn",
			"x": global_position.x,
			"y": global_position.y,
			"score": 0
		})


func _on_eat_area_body_entered(body: Node) -> void:
	# Ignore self or non-player objects
	if body == self or not (body.is_in_group("players") or body.name.begins_with("Player")):
		return

	# Only calculate eating logic from the local player's perspective
	if not is_local_player:
		return

	# Frozen players can neither eat nor be eaten
	if is_frozen or body.get("is_frozen") == true:
		return

	if body is CharacterBody2D and "score" in body:
		var target_score: int = int(body.get("score"))

		# EAT RULE 1: You are larger than the other player -> You eat them
		if self.score > target_score:
			print("[Game Mechanics] You ate player: ", body.name, " (Target Score: ", target_score, ")")
			
			# Reward: 1 point if victim has 0 score, otherwise 100% of victim's score
			var score_gained: int = maxi(1, target_score)
			add_score(score_gained)

			# Network Mode vs Offline Testing Mode
			if not offline_mode and NetworkManager.is_server_connected:
				NetworkManager.send_data({
					"type": "player_eaten",
					"eater_id": player_id,
					"victim_id": str(body.get("player_id"))
				})
			else:
				# Offline / Godot test mode: victim calls its own respawn()
				if body.has_method("respawn"):
					body.call("respawn")

		# EAT RULE 2: You are smaller than the other player -> You get eaten immediately
		# (Ensures eating works instantly even if the larger player's browser tab is inactive/throttled)
		elif target_score > self.score:
			print("[Game Mechanics] You were eaten by: ", body.name, " (Eater Score: ", target_score, ")")
			if not offline_mode and NetworkManager.is_server_connected:
				NetworkManager.send_data({
					"type": "got_eaten",
					"eater_id": str(body.get("player_id"))
				})
			respawn()

func _get_nearest_orb() -> Node2D:
	var main_node := get_tree().root.get_node_or_null("Main")
	if not main_node:
		return null

	var candidates: Array = get_tree().get_nodes_in_group("exp_orbs")
	if candidates.is_empty():
		for child in main_node.get_children():
			var lower_name := child.name.to_lower()
			if child is Node2D and ("orb" in lower_name or "exp" in lower_name or "food" in lower_name):
				candidates.append(child)

	var closest: Node2D = null
	var min_dist_sq := INF
	for orb in candidates:
		if is_instance_valid(orb) and orb is Node2D:
			var dist_sq := global_position.distance_squared_to(orb.global_position)
			if dist_sq < min_dist_sq:
				min_dist_sq = dist_sq
				closest = orb

	return closest
