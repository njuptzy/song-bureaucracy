import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('prepare', Path(__file__).with_name('prepare_manual_reference.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class HistoricalSemanticsTests(unittest.TestCase):
    def test_display_anchors_are_not_establishment_dates(self):
        for raw, anchor in [('宋沿置', 960), ('宋前期', 960), ('元丰改制', 1082), ('崇宁间', 1102)]:
            result = module.time_value(raw, anchor)
            self.assertEqual(result['kind'], 'coarse_or_unresolved')
            self.assertIsNone(result['exact_year'])
            self.assertFalse(result['anchor_verified'])

    def test_lunar_precision_is_not_discarded(self):
        raw = '北宋元祐三年闰十二月十八日'
        result = module.time_value(raw, 1088)
        self.assertEqual(result['raw'], raw)
        self.assertEqual(result['kind'], 'explicit_calendar_expression')
        self.assertIsNone(result['exact_year'])

    def test_internal_separator_does_not_create_false_entities(self):
        self.assertEqual(module.split_names('详定祠祭、太医帐案，祠部司制造案'),
                         ['详定祠祭、太医帐案', '祠部司制造案'])

    def test_missing_is_not_zero(self):
        self.assertFalse(module.nonempty(None))
        self.assertTrue(module.nonempty(0))


if __name__ == '__main__':
    unittest.main()
