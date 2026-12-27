/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

#include "ez_session.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <span>

#include "player.h"
#include "sidplayfp/SidConfig.h"
#include "sidplayfp/SidTune.h"
#include "sidplayfp/SidTuneInfo.h"
#include "stringutils.h"

namespace c64commander {

namespace {
constexpr float kFmLevelDb = -6.02f;


// The threshold libSidplayEZ applies with every combined-waveform strength.
constexpr float kCombinedWaveformThreshold = 1.0f;

/** Frames rendered per play() call while skipping; small enough to check for cancellation often. */
constexpr int kSkipBlockFrames = 4800;

void appendJsonString(std::string& out, const std::string& value) {
  out += '"';
  for (const unsigned char c : value) {
    switch (c) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (c < 0x20) {
        char escaped[8];
        std::snprintf(escaped, sizeof(escaped), "\\u%04x", c);
        out += escaped;
      } else {
        out += static_cast<char>(c);
      }
    }
  }
  out += '"';
}

const char* clockName(SidTuneInfo::clock_t clock) {
  switch (clock) {
  case SidTuneInfo::CLOCK_PAL:
    return "PAL";
  case SidTuneInfo::CLOCK_NTSC:
    return "NTSC";
  case SidTuneInfo::CLOCK_ANY:
    return "ANY";
  default:
    return "UNKNOWN";
  }
}

const char* modelName(SidTuneInfo::model_t model) {
  switch (model) {
  case SidTuneInfo::SIDMODEL_6581:
    return "MOS6581";
  case SidTuneInfo::SIDMODEL_8580:
    return "MOS8580";
  case SidTuneInfo::SIDMODEL_ANY:
    return "ANY";
  default:
    return "UNKNOWN";
  }
}

const char* compatibilityName(SidTuneInfo::compatibility_t compatibility) {
  switch (compatibility) {
  case SidTuneInfo::COMPATIBILITY_PSID:
    return "PSID";
  case SidTuneInfo::COMPATIBILITY_R64:
    return "R64";
  case SidTuneInfo::COMPATIBILITY_BASIC:
    return "BASIC";
  default:
    return "C64";
  }
}

void assignRom(std::vector<uint8_t>& target, const uint8_t* data, size_t length, size_t expected) {
  if (data && length == expected) {
    target.assign(data, data + length);
  } else {
    target.clear();
  }
}

const uint8_t* romOrNull(const std::vector<uint8_t>& rom) { return rom.empty() ? nullptr : rom.data(); }

} // namespace

int16_t floatToS16(float value) {
  const float scaled = value * 32768.0f;
  if (!(scaled > -32768.0f)) return -32768;
  if (scaled >= 32767.0f) return 32767;
  return static_cast<int16_t>(std::lrintf(scaled));
}

EzSession::EzSession(int sampleRate)
    : sampleRate_(std::clamp(sampleRate, kMinSampleRate, kMaxSampleRate)),
      player_(std::make_unique<libsidplayfp::Player>()) {}

EzSession::~EzSession() = default;

void EzSession::setRoms(const uint8_t* kernal, size_t kernalLen, const uint8_t* basic, size_t basicLen,
                        const uint8_t* chargen, size_t chargenLen) {
  assignRom(kernal_, kernal, kernalLen, kKernalBytes);
  assignRom(basic_, basic, basicLen, kBasicBytes);
  assignRom(chargen_, chargen, chargenLen, kChargenBytes);
}

bool EzSession::load(const uint8_t* data, size_t length, int songIndex, EzSidModel fallbackModel, std::string& error) {
  ready_ = false;
  if (!data || length < 4 || length > kMaxSidBytes) {
    error = "Not a SID file (size " + std::to_string(length) + " bytes)";
    return false;
  }
  sidBytes_.assign(data, data + length);
  fallbackModel_ = fallbackModel;
  songIndex_ = std::max(0, songIndex);
  return reload(error);
}

bool EzSession::reload(std::string& error) {
  ready_ = false;
  if (sidBytes_.empty()) {
    error = "No tune has been loaded";
    return false;
  }
  // The player keeps a pointer to the tune, so it is detached before the old tune is destroyed.
  player_->loadTune(nullptr);
  tune_ = std::make_unique<SidTune>(sidBytes_.data(), static_cast<uint32_t>(sidBytes_.size()));
  if (!tune_->getStatus()) {
    error = tune_->statusString() ? tune_->statusString() : "The SID file could not be parsed";
    tune_.reset();
    return false;
  }
  const SidTuneInfo* info = tune_->getInfo();
  const unsigned songs = info ? std::max(1u, info->songs()) : 1u;
  const unsigned song = std::min<unsigned>(static_cast<unsigned>(songIndex_) + 1u, songs);
  songIndex_ = static_cast<int>(song) - 1;
  tune_->selectSong(song);

  player_->setKernal(romOrNull(kernal_));
  player_->setBasic(romOrNull(basic_));
  player_->setChargen(romOrNull(chargen_));

  SidConfig config;
  config.frequency = static_cast<uint32_t>(sampleRate_);
  config.defaultC64Model = SidConfig::PAL;
  config.forceC64Model = false;
  config.defaultSidModel = fallbackModel_ == EzSidModel::Mos6581 ? SidConfig::MOS6581 : SidConfig::MOS8580;
  config.forceSidModel = false;
  config.useFilter = true;
  // Settings go on each chip as it is created, before libSidplayEZ's power-on warm-up, so the
  // first sample already has them; applied afterwards, their DC shift reached the output as a step.
  player_->setChipSetup([this](libsidplayfp::sidemu& chip) { applyProfileToChip(chip, profile_); });
  player_->setStartupDeclick(profile_.startupDeclick);
  if (!player_->setConfig(config)) {
    error = player_->error();
    return false;
  }
  if (!player_->loadTune(tune_.get())) {
    error = player_->error();
    player_->loadTune(nullptr);
    tune_.reset();
    return false;
  }
  const int chips = player_->getNumChips();
  const bool usesFm = info && info->usesOpl();
  stereoPlacement_ = chooseStereoPlacement(chips, info && info->hasSidChannels(), usesFm);
  // libsidplayfp plays the FM chip at half its output against the SIDs.
  if (usesFm) player_->setFmLevel(kFmLevelDb);
  if (stereoPlacement_ == StereoPlacement::Balanced) {
    SideLoad left, right;
    for (int chip = 0; chip < chips; ++chip) {
      const auto channel = info->sidChannel(static_cast<unsigned>(chip));
      if (chips == 1) {
        ++left.full;
        ++right.full;
      } else if (channel == SidTuneInfo::CHANNEL_LEFT) {
        ++left.full;
      } else if (channel == SidTuneInfo::CHANNEL_RIGHT) {
        ++right.full;
      } else {
        ++left.centred;
        ++right.centred;
      }
    }
    if (usesFm) {
      // The FM chip plays at unity beside a lone SID and at -3 dB beside several.
      ++(chips == 1 ? left.full : left.centred);
      ++(chips == 1 ? right.full : right.centred);
    }
    leftGain_ = balancedGain(left);
    rightGain_ = balancedGain(right);
  }
  ready_ = true;
  return true;
}

void EzSession::setProfile(const AnalogueProfile& profile) {
  profile_ = profile;
  if (!ready_) return;
  std::string error;
  reload(error);
}

void applyProfileToChip(libsidplayfp::sidemu& chip, const AnalogueProfile& profile) {
  chip.filter6581_uCoxAndCap(profile.uCox, profile.oldCap);
  chip.filter6581Curve(profile.filter6581Curve);
  chip.filter6581Gain(profile.filter6581Gain);
  chip.filter6581Saturation(profile.filter6581Saturation);
  chip.filter6581Resonance(profile.filter6581Resonance);
  chip.voice6581WaveDCOffset(profile.waveDCOffset);
  chip.filter6581ExtInDC(profile.extInDC);
  chip.voice6581DCBias(profile.voiceDCBias);
  chip.voice6581LeakageRate(profile.leakageRate);
  chip.voice6581DCDrift(profile.voiceDCDrift);
  chip.voice6581CombinedWaveforms(reSIDfp::CombinedWaveforms::AVERAGE, kCombinedWaveformThreshold);
  chip.voiceSawPulseUltra(false);
  chip.setDacLeakage(profile.dacLeakage);
  chip.externalFilterResistance(profile.externalFilterOhms);
  chip.filter8580ExternalInput(static_cast<int16_t>(std::clamp(profile.externalInput8580, -32768, 32767)));
}

StereoPlacement chooseStereoPlacement(int chips, bool tunePlacesChips, bool usesFm) {
  if (tunePlacesChips || usesFm || chips > 3) return StereoPlacement::Balanced;
  if (chips == 2) return StereoPlacement::BlendTwo;
  if (chips == 3) return StereoPlacement::CentreThree;
  return StereoPlacement::AsRendered;
}

float balancedGain(const SideLoad& load) {
  const float power = static_cast<float>(load.full) + 0.5f * static_cast<float>(load.centred);
  return power > 0.0f ? 1.0f / std::sqrt(power) : 0.0f;
}

void blendTwoChipStereo(float* left, float* right, int frames) {
  constexpr float kOwn = 0.70710678f;
  constexpr float kOther = 0.5f * kOwn;
  for (int i = 0; i < frames; ++i) {
    const float first = left[i];
    const float second = right[i];
    left[i] = first * kOwn + second * kOther;
    right[i] = first * kOther + second * kOwn;
  }
}

void centreThreeChipMix(float* mono, float* right, int frames) {
  constexpr float kGain = 0.5f;
  for (int i = 0; i < frames; ++i) {
    mono[i] *= kGain;
    right[i] = mono[i];
  }
}

int EzSession::render(int16_t* out, int frames) {
  if (!ready_ || !out || frames <= 0 || player_->isJammed()) return 0;
  if (left_.size() < static_cast<size_t>(frames)) {
    left_.resize(frames);
    right_.resize(frames);
  }
  const bool mono = stereoPlacement_ == StereoPlacement::CentreThree;
  const auto produced = static_cast<int>(player_->play(
      std::span<float>(left_.data(), frames), mono ? std::span<float>() : std::span<float>(right_.data(), frames), {}));
  const int count = std::clamp(produced, 0, frames);
  if (stereoPlacement_ == StereoPlacement::BlendTwo) blendTwoChipStereo(left_.data(), right_.data(), count);
  if (mono) centreThreeChipMix(left_.data(), right_.data(), count);
  if (stereoPlacement_ == StereoPlacement::Balanced) {
    for (int i = 0; i < count; ++i) {
      left_[i] *= leftGain_;
      right_[i] *= rightGain_;
    }
  }
  for (int i = 0; i < count; ++i) {
    out[i * 2] = floatToS16(left_[i]);
    out[i * 2 + 1] = floatToS16(right_[i]);
  }
  return count;
}

int64_t EzSession::skip(int64_t frames, const std::atomic<bool>* cancel) {
  if (!ready_ || frames <= 0) return 0;
  std::vector<int16_t> scratch(static_cast<size_t>(kSkipBlockFrames) * kChannels);
  int64_t skipped = 0;
  while (skipped < frames) {
    if (cancel && cancel->load(std::memory_order_relaxed)) break;
    const int want = static_cast<int>(std::min<int64_t>(kSkipBlockFrames, frames - skipped));
    const int got = render(scratch.data(), want);
    if (got <= 0) break;
    skipped += got;
  }
  return skipped;
}

int EzSession::chips() const { return ready_ ? player_->getNumChips() : 0; }

std::string EzSession::tuneInfoJson() const {
  if (!ready_ || !tune_) return "null";
  const SidTuneInfo* info = tune_->getInfo();
  if (!info) return "null";
  std::string out = "{";
  auto number = [&out](const char* key, long long value, bool comma = true) {
    out += '"';
    out += key;
    out += "\":";
    out += std::to_string(value);
    if (comma) out += ',';
  };
  auto text = [&out](const char* key, const std::string& value) {
    out += '"';
    out += key;
    out += "\":";
    appendJsonString(out, value);
    out += ',';
  };
  number("songs", info->songs());
  number("startSong", info->startSong());
  number("currentSong", info->currentSong());
  number("loadAddress", info->loadAddr());
  number("initAddress", info->initAddr());
  number("playAddress", info->playAddr());
  number("c64dataLen", info->c64dataLen());
  number("songSpeed", info->songSpeed());
  number("sidChips", info->sidChips());
  text("clock", clockName(info->clockSpeed()));
  text("format", info->formatString() ? info->formatString() : "");
  text("compatibility", compatibilityName(info->compatibility()));
  out += "\"sidChipBases\":[";
  for (int i = 0; i < info->sidChips(); ++i) {
    if (i) out += ',';
    out += std::to_string(info->sidChipBase(static_cast<unsigned>(i)));
  }
  out += "],\"sidModels\":[";
  for (int i = 0; i < info->sidChips(); ++i) {
    if (i) out += ',';
    appendJsonString(out, modelName(info->sidModel(static_cast<unsigned>(i))));
  }
  out += "],\"infoStrings\":[";
  for (unsigned i = 0; i < info->numberOfInfoStrings(); ++i) {
    if (i) out += ',';
    const char* raw = info->infoString(i);
    appendJsonString(out, raw ? stringutils::extendedASCIItoUTF8(raw) : std::string());
  }
  out += "],\"engine\":\"libSidplayEZ\",\"revision\":";
  appendJsonString(out, libraryRevision());
  out += '}';
  return out;
}

} // namespace c64commander
