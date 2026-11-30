UUID := multimonitor-suite@psyhlo
EXT_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
JS_FILES := $(shell find . -maxdepth 4 -name '*.js' | sort)

.PHONY: all compile-schemas test check install uninstall

all: check

compile-schemas:
	glib-compile-schemas --strict schemas

test:
	gjs -m tests/layoutModel.test.js
	gjs -m tests/placementModel.test.js
	gjs -m tests/titlebarModel.test.js
	gjs -m tests/overviewModel.test.js
	gjs -m tests/panelAllocation.test.js
	gjs -m tests/indicatorId.test.js
	gjs -m tests/cssValidation.test.js

check: compile-schemas
	python3 -m json.tool metadata.json > /dev/null
	@for f in $(JS_FILES); do \
		echo "Checking syntax: $$f"; \
		node --input-type=module --check < "$$f" || exit 1; \
	done
	$(MAKE) test

install: compile-schemas
	mkdir -p "$(HOME)/.local/share/gnome-shell/extensions"
	rm -rf "$(EXT_DIR)"
	ln -s "$(CURDIR)" "$(EXT_DIR)"
	@echo "Installed symlink: $(EXT_DIR) -> $(CURDIR)"

uninstall:
	rm -rf "$(EXT_DIR)"
	@echo "Removed: $(EXT_DIR)"
