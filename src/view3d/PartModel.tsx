import { memo } from 'react';
import { resolveModelKind } from './helpers.ts';
import {
  BatteryPart,
  BreakerPart,
  BridgePart,
  CapacitorPart,
  DiodePart,
  DipSwitchPart,
  DiscPart,
  FuncGenPart,
  FusePart,
  GroundPart,
  InductorPart,
  KeypadPart,
  LedPart,
  LogicIoPart,
  PotentiometerPart,
  PtcPart,
  PushbuttonPart,
  ResistorPart,
  RotaryPart,
  SolarPart,
  SolenoidPart,
  SourceBoxPart,
  SwitchPart,
  TransformerPart,
} from './partsBasic.tsx';
import {
  BoardAvrPart,
  BoardFpgaPart,
  BoardMcuPart,
  BoardRp2040Part,
  DcMotorPart,
  DipClickLayer,
  IcPart,
  KeypadClickLayer,
  LcdPart,
  ModulePart,
  RelayPart,
  SensorModulePart,
  ServoPart,
  SevenSegPart,
  SpeakerPart,
  StepperPart,
  BuzzerPart,
  To220Part,
  To92Part,
  XtalPart,
} from './partsChips.tsx';
import { DmmPart } from './partsDmm.tsx';
import { DetailModel } from './models/DetailModel.tsx';
import { detailFor } from './models/detail.ts';
import type { PartProps } from './primitives.tsx';

/** Resolves the right 3D model for a placed component (named catalog parts resolve via `deviceId`). */
function PartModelImpl({ comp, def }: PartProps) {
  const kind = resolveModelKind(comp, def);
  const p = { comp, def };
  const detail = detailFor(comp.props.deviceId);
  if (detail === 'fpga_board') return <BoardFpgaPart {...p} />;
  if (detail) return <DetailModel id={detail} {...p} />;
  switch (kind) {
    case 'ground':
      return <GroundPart {...p} />;
    case 'source_box':
      return <SourceBoxPart {...p} />;
    case 'battery':
      return <BatteryPart {...p} />;
    case 'func_gen':
      return <FuncGenPart {...p} />;
    case 'resistor':
      return <ResistorPart {...p} />;
    case 'potentiometer':
      return <PotentiometerPart {...p} />;
    case 'capacitor':
      return <CapacitorPart {...p} />;
    case 'inductor':
      return <InductorPart {...p} />;
    case 'switch':
      return <SwitchPart {...p} />;
    case 'pushbutton':
      return <PushbuttonPart {...p} />;
    case 'relay':
      return <RelayPart {...p} />;
    case 'diode':
      return <DiodePart {...p} />;
    case 'led':
      return <LedPart {...p} />;
    case 'photodiode':
      return <LedPart {...p} passive />;
    case 'fuse':
      return <FusePart {...p} />;
    case 'ptc':
      return <PtcPart {...p} />;
    case 'breaker':
      return <BreakerPart {...p} />;
    case 'disc':
      return <DiscPart {...p} />;
    case 'solar':
      return <SolarPart {...p} />;
    case 'to92':
      return <To92Part {...p} />;
    case 'to220':
      return <To220Part {...p} />;
    case 'xtal':
      return <XtalPart {...p} />;
    case 'module':
      return <ModulePart {...p} />;
    case 'sensor_module':
      return <SensorModulePart {...p} />;
    case 'transformer':
      return <TransformerPart {...p} />;
    case 'solenoid':
      return <SolenoidPart {...p} />;
    case 'bridge':
      return <BridgePart {...p} />;
    case 'dip_switch':
      return (
        <>
          <DipSwitchPart {...p} />
          <DipClickLayer comp={comp} />
        </>
      );
    case 'rotary':
      return <RotaryPart {...p} />;
    case 'keypad':
      return (
        <>
          <KeypadPart {...p} />
          <KeypadClickLayer comp={comp} />
        </>
      );
    case 'seven_seg':
      return <SevenSegPart {...p} />;
    case 'lcd':
      return <LcdPart {...p} />;
    case 'dc_motor':
      return <DcMotorPart {...p} />;
    case 'stepper':
      return <StepperPart {...p} />;
    case 'servo':
      return <ServoPart {...p} />;
    case 'speaker':
      return <SpeakerPart {...p} />;
    case 'buzzer':
      return <BuzzerPart {...p} />;
    case 'board_avr':
      return <BoardAvrPart {...p} />;
    case 'board_rp2040':
      return <BoardRp2040Part {...p} />;
    case 'board_mcu':
      return <BoardMcuPart {...p} />;
    case 'board_fpga':
      return <BoardFpgaPart {...p} />;
    case 'logic_io':
      return <LogicIoPart {...p} />;
    case 'dmm':
      return <DmmPart {...p} />;
    case 'sip':
    case 'ic':
    case 'generic':
    default:
      return <IcPart {...p} />;
  }
}

export const PartModel = memo(PartModelImpl, (a, b) => a.comp === b.comp && a.def === b.def);
